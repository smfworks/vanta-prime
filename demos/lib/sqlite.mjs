import { execFileSync } from "node:child_process";

export function sqliteExec(dbPath, sql) {
  execFileSync(
    "python3",
    [
      "-c",
      "import sqlite3,sys; con=sqlite3.connect(sys.argv[1]); con.execute(sys.argv[2]); con.commit(); con.close()",
      dbPath,
      sql,
    ],
    { stdio: "pipe" }
  );
}
