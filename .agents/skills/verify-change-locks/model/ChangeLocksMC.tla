---- MODULE ChangeLocksMC ----
EXTENDS ChangeLocks

MC_Apps == {"app1", "app2"}
MC_SshSlots == {"s1", "s2"}
MC_UpdSlots == {"u1", "u2"}
MC_TermSlots == {"t1", "t2"}
MC_InstallDirs == {"d1", "d2"}
MC_AppDir == [a \in MC_Apps |-> IF a = "app1" THEN "d1" ELSE "d2"]

====
