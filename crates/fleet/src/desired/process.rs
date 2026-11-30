//! The one boundary through which fleet operations run programs (`gh`, `ssh`,
//! `tailscale`). Tests replace it, so they never touch a real host or org.

#[cfg(unix)]
use std::io::Read as _;
#[cfg(unix)]
use std::os::fd::{AsRawFd, BorrowedFd};
#[cfg(not(windows))]
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

#[cfg(not(windows))]
use tokio::io::{AsyncReadExt, AsyncWriteExt};
#[cfg(not(windows))]
use tokio::process::{Child, Command};

#[cfg(windows)]
mod windows;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandResult {
    pub stdout: String,
    pub stderr: String,
    pub returncode: i32,
}

impl CommandResult {
    pub fn ok(stdout: impl Into<String>) -> Self {
        Self {
            stdout: stdout.into(),
            stderr: String::new(),
            returncode: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{}", self.message())]
pub struct CommandError {
    pub command: Vec<String>,
    pub returncode: i32,
    pub output: String,
}

impl CommandError {
    pub fn new(command: &[String], returncode: i32, output: &str) -> Self {
        Self {
            command: command.to_vec(),
            returncode,
            output: output.trim().to_string(),
        }
    }

    fn message(&self) -> String {
        if self.output.is_empty() {
            format!("command exited {}", self.returncode)
        } else {
            self.output.clone()
        }
    }
}

/// What a non-zero exit status means to the caller.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NonZeroExit {
    /// It's an error carrying the command's output.
    Error,
    /// It's returned in the result for the caller to inspect.
    Return,
}

impl NonZeroExit {
    /// The finished command's result, or an error carrying its stderr (else
    /// its stdout) when a non-zero exit is an error.
    fn check(self, command: &[String], result: CommandResult) -> Result<CommandResult, CommandError> {
        if self == Self::Error && result.returncode != 0 {
            let output = if result.stderr.trim().is_empty() {
                result.stdout.trim()
            } else {
                result.stderr.trim()
            };
            return Err(CommandError::new(command, result.returncode, output));
        }
        Ok(result)
    }
}

/// Why `program` could not be started.
fn spawn_error(command: &[String], program: &str, error: &std::io::Error) -> CommandError {
    if error.kind() == std::io::ErrorKind::NotFound {
        CommandError::new(command, 127, &format!("{program} is not installed"))
    } else {
        CommandError::new(command, 127, &format!("cannot run {program}: {error}"))
    }
}

pub trait CommandRunner: Send + Sync {
    /// Runs `command` with a deadline covering stdin, output collection, and process exit.
    fn run(
        &self,
        command: &[String],
        input: Option<&str>,
        timeout: Duration,
        non_zero: NonZeroExit,
    ) -> Result<CommandResult, CommandError>;
}

/// Runs real programs. Output is decoded lossily: Windows consoles emit
/// non-UTF-8 bytes. Timeouts cancel pipe I/O and kill Unix process groups.
/// On Windows only the direct child is killed; descendants may continue running.
/// Cleanup is bounded and best effort if the OS delays termination or I/O cancellation.
#[derive(Debug, Default, Clone, Copy)]
pub struct SubprocessRunner;

impl CommandRunner for SubprocessRunner {
    fn run(
        &self,
        command: &[String],
        input: Option<&str>,
        timeout: Duration,
        non_zero: NonZeroExit,
    ) -> Result<CommandResult, CommandError> {
        run_with_optional_lock(command, input, timeout, non_zero, None)
    }
}

/// Runs real programs while a Perl supervisor in the child's process group keeps an
/// inherited `change.lock` file descriptor open until the child exits or its deadline
/// expires. Even if the parent app quits mid-command and the child (such as OpenSSH)
/// closes extra descriptors on startup, the supervisor holds the OS lock until the
/// command finishes or times out, then terminates the whole process group.
#[derive(Debug, Clone)]
pub struct LockedSubprocessRunner {
    lock: Arc<std::fs::File>,
}

/// Supervisor script for `LockedSubprocessRunner`:
/// - Runs inside the child's `process_group(0)` while holding the inherited `change.lock` fd.
/// - Reports `exec` failures back to Rust via an `O_CLOEXEC` pipe so missing executables keep
///   their original OS error instead of looking like an exit-127 program.
/// - Enforces the command deadline itself, killing the entire process group (`kill KILL, -$$`)
///   so a hung command cannot hold `change.lock` past its timeout even if the app quits.
#[cfg(unix)]
const LOCK_SUPERVISOR_PERL: &str = r#"
use strict;
use warnings;
no warnings 'exec';
use Fcntl qw(F_SETFD FD_CLOEXEC);
use POSIX qw(:sys_wait_h);
use Time::HiRes qw(clock_gettime CLOCK_MONOTONIC sleep);

my ($timeout_ms, $lock_fd, $err_fd, $prog, @args) = @ARGV;
# Keep change.lock in this supervisor only: mark it CLOEXEC before fork/exec so neither
# the direct child nor any background descendant it spawns can retain the lock after exit.
open(my $lf, "<&=", $lock_fd) or die "lock fd $lock_fd: $!\n";
fcntl($lf, F_SETFD, FD_CLOEXEC) or die "cloexec lock fd: $!\n";
open(my $ew, ">&=", $err_fd) or die "exec err fd $err_fd: $!\n";
fcntl($ew, F_SETFD, FD_CLOEXEC) or die "cloexec err fd: $!\n";

my $pid = fork();
die "fork: $!\n" unless defined $pid;
if ($pid == 0) {
    exec { $prog } ($prog, @args);
    my $errno = $! + 0;
    syswrite($ew, "$errno\n");
    POSIX::_exit(127);
}
close($ew);

my $deadline = clock_gettime(CLOCK_MONOTONIC) + ($timeout_ms / 1000.0);
while (1) {
    my $res = waitpid($pid, WNOHANG);
    if ($res == $pid) {
        my $status = $?;
        if ($status & 127) {
            POSIX::_exit(128 + ($status & 127));
        }
        POSIX::_exit($status >> 8);
    }
    if (clock_gettime(CLOCK_MONOTONIC) >= $deadline) {
        kill("KILL", -$$);
        POSIX::_exit(124);
    }
    my $remaining = $deadline - clock_gettime(CLOCK_MONOTONIC);
    sleep($remaining < 0.05 ? ($remaining > 0 ? $remaining : 0.001) : 0.05);
}
"#;

impl LockedSubprocessRunner {
    pub fn new(lock: Arc<std::fs::File>) -> Self {
        Self { lock }
    }
}

impl CommandRunner for LockedSubprocessRunner {
    fn run(
        &self,
        command: &[String],
        input: Option<&str>,
        timeout: Duration,
        non_zero: NonZeroExit,
    ) -> Result<CommandResult, CommandError> {
        let lock = self
            .lock
            .try_clone()
            .map_err(|e| CommandError::new(command, 1, &format!("cannot share change lock: {e}")))?;
        run_with_optional_lock(command, input, timeout, non_zero, Some(lock))
    }
}

fn run_with_optional_lock(
    command: &[String],
    input: Option<&str>,
    timeout: Duration,
    non_zero: NonZeroExit,
    lock: Option<std::fs::File>,
) -> Result<CommandResult, CommandError> {
    #[cfg(windows)]
    {
        let _ = lock;
        return windows::run(command, input, timeout, non_zero);
    }

    #[cfg(not(windows))]
    // This synchronous boundary is also called from Tokio tasks. A scoped thread
    // keeps its private runtime outside any runtime entered by the caller.
    std::thread::scope(|scope| {
        scope
            .spawn(move || {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|e| CommandError::new(command, 1, &format!("cannot start command runtime: {e}")))?;
                runtime.block_on(run_subprocess(command, input, timeout, non_zero, lock))
            })
            .join()
            .expect("command runtime thread does not panic")
    })
}

#[cfg(not(windows))]
async fn run_subprocess(
    command: &[String],
    input: Option<&str>,
    timeout: Duration,
    non_zero: NonZeroExit,
    lock: Option<std::fs::File>,
) -> Result<CommandResult, CommandError> {
    let Some((program, args)) = command.split_first() else {
        return Err(CommandError::new(command, 127, "empty command"));
    };
    let deadline = tokio::time::Instant::now() + timeout;
    // Give the supervisor's fallback deadline a small margin past Rust's own timeout so an alive
    // parent reports `timed out after Ns` cleanly, while an exited parent still bounds the lock.
    let supervisor_timeout_ms = u64::try_from(timeout.as_millis())
        .unwrap_or(u64::MAX)
        .saturating_add(250);
    #[cfg(unix)]
    let (mut exec_err_rx, held_fds) = if let Some(lock_file) = lock {
        let (rx, tx) =
            std::io::pipe().map_err(|e| CommandError::new(command, 1, &format!("cannot create exec pipe: {e}")))?;
        let lock_dup = rustix::io::fcntl_dupfd_cloexec(&lock_file, 3)
            .map_err(|e| CommandError::new(command, 1, &format!("cannot share change lock: {e}")))?;
        let err_dup = rustix::io::fcntl_dupfd_cloexec(&tx, 3)
            .map_err(|e| CommandError::new(command, 1, &format!("cannot share exec pipe: {e}")))?;
        drop(lock_file);
        drop(tx);
        (Some(rx), Some((lock_dup, err_dup)))
    } else {
        (None, None)
    };
    #[cfg(not(unix))]
    let _ = lock;

    let mut builder = {
        #[cfg(unix)]
        if let Some((ref lock_dup, ref err_dup)) = held_fds {
            let mut perl = Command::new("/usr/bin/perl");
            perl.args([
                "-e",
                LOCK_SUPERVISOR_PERL,
                "--",
                &supervisor_timeout_ms.to_string(),
                &lock_dup.as_raw_fd().to_string(),
                &err_dup.as_raw_fd().to_string(),
            ])
            .arg(program)
            .args(args);
            perl
        } else {
            let mut direct = Command::new(program);
            direct.args(args);
            direct
        }
        #[cfg(not(unix))]
        {
            let mut direct = Command::new(program);
            direct.args(args);
            direct
        }
    };
    builder
        // Also covers Tailscale invoked through an SSH ProxyCommand.
        .env("TAILSCALE_BE_CLI", "1")
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // Descendants can retain the pipes after the immediate child exits.
    #[cfg(unix)]
    builder.process_group(0);
    // Clear CLOEXEC in the child for the duplicated lock fd and exec-error pipe fd (>= 3).
    #[cfg(unix)]
    if let Some((ref lock_dup, ref err_dup)) = held_fds {
        let lock_raw = lock_dup.as_raw_fd();
        let err_raw = err_dup.as_raw_fd();
        // SAFETY: Runs in the child after fork() and before exec(). Both descriptors stay open
        // in `held_fds` until `spawn()` returns, so `lock_raw` and `err_raw` (>= 3) are valid
        // open descriptors in the child, and `fcntl(F_SETFD)` is async-signal-safe.
        unsafe {
            builder.pre_exec(move || {
                rustix::io::fcntl_setfd(BorrowedFd::borrow_raw(lock_raw), rustix::io::FdFlags::empty())
                    .map_err(std::io::Error::from)?;
                rustix::io::fcntl_setfd(BorrowedFd::borrow_raw(err_raw), rustix::io::FdFlags::empty())
                    .map_err(std::io::Error::from)
            });
        }
    }
    let mut child = builder.spawn().map_err(|e| spawn_error(command, program, &e))?;
    #[cfg(unix)]
    drop(held_fds);
    // Keep this before wait() clears the child ID; the process group may outlive it.
    #[cfg(unix)]
    let process_group = child
        .id()
        .and_then(|id| i32::try_from(id).ok())
        .and_then(rustix::process::Pid::from_raw);

    let result = tokio::time::timeout_at(deadline, collect_output(&mut child, input)).await;
    let result = match result {
        Ok(Ok(result)) => result,
        failure => {
            #[cfg(unix)]
            if let Some(process_group) = process_group {
                // Cleanup is best effort: the group may already have exited.
                let _ = rustix::process::kill_process_group(process_group, rustix::process::Signal::KILL);
            }
            // The timed-out future has dropped every pipe, cancelling all I/O.
            // Cleanup errors do not replace the original timeout/wait failure.
            let _ = child.start_kill();
            // Bound reaping too; kill_on_drop is a fallback if the OS delays exit.
            let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;
            return Err(match failure {
                Err(_) => CommandError::new(command, 124, &format!("timed out after {}s", timeout.as_secs())),
                Ok(Err(e)) => CommandError::new(command, 1, &format!("cannot wait for {program}: {e}")),
                Ok(Ok(_)) => unreachable!("successful output was handled above"),
            });
        }
    };
    #[cfg(unix)]
    if let Some(ref mut rx) = exec_err_rx {
        let mut buf = String::new();
        if rx.read_to_string(&mut buf).is_ok()
            && let Ok(errno) = buf.trim().parse::<i32>()
        {
            return Err(spawn_error(command, program, &std::io::Error::from_raw_os_error(errno)));
        }
    }
    non_zero.check(command, result)
}

#[cfg(not(windows))]
async fn collect_output(child: &mut Child, input: Option<&str>) -> std::io::Result<CommandResult> {
    let stdin = child.stdin.take();
    let mut stdout = child.stdout.take().expect("piped stdout");
    let mut stderr = child.stderr.take().expect("piped stderr");
    let writer = async move {
        if let Some(mut stdin) = stdin {
            // Programs that exit without reading input communicate that in their status.
            let _ = stdin.write_all(input.unwrap_or_default().as_bytes()).await;
        }
    };
    let out_reader = async move {
        let mut buf = Vec::new();
        // A read error leaves the output collected so far.
        let _ = stdout.read_to_end(&mut buf).await;
        buf
    };
    let err_reader = async move {
        let mut buf = Vec::new();
        // A read error leaves the output collected so far.
        let _ = stderr.read_to_end(&mut buf).await;
        buf
    };
    let (_, stdout, stderr, status) = tokio::join!(writer, out_reader, err_reader, child.wait());
    Ok(CommandResult {
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
        returncode: status?.code().unwrap_or(-1),
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::Instant;

    fn sh(script: &str) -> Vec<String> {
        vec!["/bin/sh".into(), "-c".into(), script.into()]
    }

    #[test]
    fn replaces_non_utf8_console_bytes() {
        let result = SubprocessRunner
            .run(
                &sh("printf 'windows: \\373\\n'"),
                None,
                Duration::from_secs(10),
                NonZeroExit::Error,
            )
            .unwrap();
        assert_eq!(result.stdout, "windows: \u{fffd}\n");
    }

    #[test]
    fn failures_carry_stderr_then_stdout() {
        let e = SubprocessRunner
            .run(
                &sh("echo out; echo bad >&2; exit 3"),
                None,
                Duration::from_secs(10),
                NonZeroExit::Error,
            )
            .unwrap_err();
        assert_eq!((e.returncode, e.to_string()), (3, "bad".to_string()));
        let e = SubprocessRunner
            .run(&sh("exit 4"), None, Duration::from_secs(10), NonZeroExit::Error)
            .unwrap_err();
        assert_eq!(e.to_string(), "command exited 4");
    }

    #[test]
    fn stdin_is_delivered_and_timeouts_kill() {
        let r = SubprocessRunner
            .run(&sh("cat"), Some("payload"), Duration::from_secs(10), NonZeroExit::Error)
            .unwrap();
        assert_eq!(r.stdout, "payload");
        let e = SubprocessRunner
            .run(&sh("sleep 5"), None, Duration::from_millis(200), NonZeroExit::Error)
            .unwrap_err();
        assert_eq!(e.returncode, 124);
    }

    #[test]
    fn exited_child_with_inherited_pipes_still_times_out() {
        for script in ["sleep 2 2>/dev/null & exit 0", "sleep 2 >/dev/null & exit 0"] {
            let started = Instant::now();
            let error = SubprocessRunner
                .run(&sh(script), None, Duration::from_millis(100), NonZeroExit::Error)
                .unwrap_err();
            assert_eq!(error, CommandError::new(&sh(script), 124, "timed out after 0s"));
            assert!(
                started.elapsed() < Duration::from_secs(1),
                "output draining exceeded the deadline"
            );
        }
    }

    #[test]
    fn blocked_stdin_is_cancelled_even_after_child_exit() {
        let payload = "x".repeat(1024 * 1024);
        for script in ["sleep 2", "sleep 2 <&0 >/dev/null 2>&1 & exit 0"] {
            let started = Instant::now();
            let error = SubprocessRunner
                .run(
                    &sh(script),
                    Some(&payload),
                    Duration::from_millis(100),
                    NonZeroExit::Error,
                )
                .unwrap_err();
            assert_eq!(error.returncode, 124);
            assert!(
                started.elapsed() < Duration::from_secs(1),
                "stdin writing exceeded the deadline"
            );
        }
    }

    #[test]
    fn timeout_kills_descendant_after_direct_child_exits() {
        let directory = tempfile::tempdir().unwrap();
        let marker = directory.path().join("descendant-survived");
        // Pass the path as a shell argument so no path bytes become shell syntax.
        let command = vec![
            "/bin/sh".into(),
            "-c".into(),
            "(sleep 0.4; printf survived > \"$1\") & exit 0".into(),
            "fleet-process-test".into(),
            marker.to_string_lossy().into_owned(),
        ];
        let error = SubprocessRunner
            .run(&command, None, Duration::from_millis(100), NonZeroExit::Error)
            .unwrap_err();
        assert_eq!(error.returncode, 124);
        std::thread::sleep(Duration::from_millis(500));
        assert!(!marker.exists(), "the descendant survived timeout cleanup");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn synchronous_runner_can_be_called_inside_tokio() {
        let payload = "output\n".repeat(32 * 1024);
        let result = SubprocessRunner
            .run(
                &sh("cat | cat; printf error >&2; exit 7"),
                Some(&payload),
                Duration::from_secs(10),
                NonZeroExit::Return,
            )
            .unwrap();
        assert_eq!(
            result,
            CommandResult {
                stdout: payload,
                stderr: "error".into(),
                returncode: 7
            }
        );
    }

    #[test]
    fn missing_program_is_reported() {
        let e = SubprocessRunner
            .run(
                &["/nonexistent/fleet-test".into()],
                None,
                Duration::from_secs(1),
                NonZeroExit::Error,
            )
            .unwrap_err();
        assert_eq!(e.to_string(), "/nonexistent/fleet-test is not installed");
    }

    #[test]
    fn locked_runner_delivers_stdin_output_and_exit_code() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("change.lock");
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&lock_path)
            .unwrap();
        file.try_lock().unwrap();
        let runner = LockedSubprocessRunner::new(Arc::new(file));

        let result = runner
            .run(
                &sh("cat; printf err >&2; exit 7"),
                Some("payload"),
                Duration::from_secs(10),
                NonZeroExit::Return,
            )
            .unwrap();
        assert_eq!(
            result,
            CommandResult {
                stdout: "payload".into(),
                stderr: "err".into(),
                returncode: 7,
            }
        );
    }

    #[tokio::test]
    async fn locked_subprocess_keeps_lock_held_after_parent_drops_handle_and_child_closes_fds() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("change.lock");
        let marker = dir.path().join("started");
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&lock_path)
            .unwrap();
        file.try_lock().unwrap();

        // Simulate OpenSSH closing all descriptors above stderr (closefrom(3)).
        let command = vec![
            "/usr/bin/perl".into(),
            "-e".into(),
            "use POSIX (); POSIX::close($_) for 3..64; open(my $f, '>', $ARGV[0]) or die $!; close($f); select(undef, undef, undef, 0.5);".into(),
            marker.to_string_lossy().into_owned(),
        ];

        // Move the ONLY Rust File handle to change.lock into run_subprocess, which drops it
        // immediately after spawn(). Only the `/bin/sh` supervisor holds the OS lock now.
        let handle = tokio::spawn(async move {
            run_subprocess(&command, None, Duration::from_secs(10), NonZeroExit::Error, Some(file)).await
        });

        let deadline = Instant::now() + Duration::from_secs(5);
        while !marker.exists() {
            assert!(Instant::now() < deadline, "child never reached steady state");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }

        let probe = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&lock_path)
            .unwrap();
        assert!(
            matches!(probe.try_lock(), Err(std::fs::TryLockError::WouldBlock)),
            "change.lock must stay held by the supervisor while the child runs"
        );

        handle.await.unwrap().unwrap();
        probe
            .try_lock()
            .expect("change.lock must be released once the child exits");
    }

    #[test]
    fn locked_runner_timeout_kills_supervisor_and_releases_lock() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("change.lock");
        let marker = dir.path().join("descendant-survived");
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&lock_path)
            .unwrap();
        file.try_lock().unwrap();
        let runner = LockedSubprocessRunner::new(Arc::new(file));

        let command = vec![
            "/bin/sh".into(),
            "-c".into(),
            "(sleep 0.4; printf survived > \"$1\") & wait".into(),
            "fleet-lock-timeout-test".into(),
            marker.to_string_lossy().into_owned(),
        ];
        let error = runner
            .run(&command, None, Duration::from_millis(100), NonZeroExit::Error)
            .unwrap_err();
        assert_eq!(error.returncode, 124);
        drop(runner);

        let probe = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&lock_path)
            .unwrap();
        probe
            .try_lock()
            .expect("change.lock must be free after timeout cleanup and runner drop");
        std::thread::sleep(Duration::from_millis(500));
        assert!(!marker.exists(), "descendant survived locked timeout cleanup");
    }

    #[test]
    fn locked_runner_reports_missing_program_and_preserves_exit_127() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("change.lock");
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&lock_path)
            .unwrap();
        file.try_lock().unwrap();
        let runner = LockedSubprocessRunner::new(Arc::new(file));

        let missing = runner
            .run(
                &["/nonexistent/fleet-test".into()],
                None,
                Duration::from_secs(5),
                NonZeroExit::Return,
            )
            .unwrap_err();
        assert_eq!(missing.to_string(), "/nonexistent/fleet-test is not installed");

        let real_127 = runner
            .run(&sh("exit 127"), None, Duration::from_secs(5), NonZeroExit::Return)
            .unwrap();
        assert_eq!(real_127.returncode, 127);
    }

    #[test]
    fn locked_supervisor_enforces_deadline_and_frees_lock_after_parent_exits() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("change.lock");
        let marker = dir.path().join("started");

        // Spawn a separate parent process that acquires change.lock, launches the real
        // LOCK_SUPERVISOR_PERL around `sleep 10` with a 300ms deadline, then exits immediately
        // (simulating an app quit/crash while SSH is hung).
        let helper = r#"
use strict;
use warnings;
no warnings 'exec';
use Fcntl qw(:flock F_SETFD);
use POSIX ();

my ($lock_path, $marker, $supervisor) = @ARGV;
open(my $lf, "+>>", $lock_path) or die "open lock: $!\n";
flock($lf, LOCK_EX | LOCK_NB) or die "flock: $!\n";
fcntl($lf, F_SETFD, 0) or die "clear cloexec lock: $!\n";

my $lock_fd = fileno($lf);

pipe(my $er, my $ew) or die "pipe: $!\n";
fcntl($ew, F_SETFD, 0) or die "clear cloexec pipe: $!\n";
my $err_fd = fileno($ew);

my $pid = fork();
die "fork: $!\n" unless defined $pid;
if ($pid == 0) {
    close($er);
    POSIX::setsid() or die "setsid: $!\n";
    exec(
        "/usr/bin/perl", "-e", $supervisor, "--", "300", "$lock_fd", "$err_fd",
        "/bin/sh", "-c", 'printf ready > "$1"; exec sleep 10', "sh", $marker
    );
    POSIX::_exit(127);
}
# Wait until the child command is running, then exit the parent abruptly without killing child.
my $deadline = time() + 5;
while (!-e $marker) {
    die "child never started\n" if time() > $deadline;
    select(undef, undef, undef, 0.02);
}
POSIX::_exit(0);
"#;

        let status = std::process::Command::new("/usr/bin/perl")
            .args([
                "-e",
                helper,
                "--",
                &lock_path.to_string_lossy(),
                &marker.to_string_lossy(),
                LOCK_SUPERVISOR_PERL,
            ])
            .status()
            .unwrap();
        assert!(status.success(), "helper parent failed");

        let probe = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&lock_path)
            .unwrap();
        // Right after parent exits, the detached supervisor MUST still hold change.lock.
        assert!(
            matches!(probe.try_lock(), Err(std::fs::TryLockError::WouldBlock)),
            "detached supervisor must hold change.lock immediately after parent exit"
        );

        // Within ~2s (far shorter than `sleep 10`), the supervisor's own 300ms deadline must
        // kill the process group and release change.lock.
        let started = Instant::now();
        let deadline = started + Duration::from_secs(3);
        loop {
            if probe.try_lock().is_ok() {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "detached supervisor failed to enforce deadline and release change.lock"
            );
            std::thread::sleep(Duration::from_millis(30));
        }
        assert!(started.elapsed() < Duration::from_secs(3), "lock release took too long");
    }

    #[tokio::test]
    async fn locked_subprocess_descendant_cannot_retain_lock_after_direct_child_exits() {
        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("change.lock");
        let pid_file = dir.path().join("bg.pid");
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&lock_path)
            .unwrap();
        file.try_lock().unwrap();

        // Direct child spawns a long-lived background descendant (closing stdio pipes so
        // collect_output finishes immediately) and exits 0. Because the supervisor marks
        // change.lock CLOEXEC before exec, the descendant must NOT inherit change.lock.
        let command = vec![
            "/bin/sh".into(),
            "-c".into(),
            "sleep 10 </dev/null >/dev/null 2>&1 & printf '%s' \"$!\" > \"$1\"; exit 0".into(),
            "fleet-descendant-lock-test".into(),
            pid_file.to_string_lossy().into_owned(),
        ];

        run_subprocess(&command, None, Duration::from_secs(5), NonZeroExit::Error, Some(file))
            .await
            .unwrap();

        let bg_pid = std::fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse::<i32>()
            .unwrap();
        let probe = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&lock_path)
            .unwrap();
        let lock_result = probe.try_lock();
        if let Some(pid) = rustix::process::Pid::from_raw(bg_pid) {
            let _ = rustix::process::kill_process(pid, rustix::process::Signal::KILL);
        }
        lock_result.expect("background descendant must not retain change.lock after direct child exits");
    }
}
