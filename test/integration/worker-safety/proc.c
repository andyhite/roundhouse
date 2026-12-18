// The worker-safety probe's process helper (macOS only; docs/standalone/worker-safety.md). Two commands:
//
//   proc exec-disclaimed <program> [args…]   replaces itself with program, which becomes responsible for itself: every process
//                                            it then starts, at any depth, through setsid, setpgid and reparenting to launchd,
//                                            reports it as responsible while it lives
//   proc responsible <pid>…                  prints "<pid> <responsible pid>" per pid, 0 when the pid is gone
//
// The kernel answers a process's own pid once its responsible process has exited, so the attribution holds only while the
// responsible process (the probe's per-attempt owner) is alive. Private libsystem calls: the probe compiles this with cc.
#include <errno.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

extern char **environ;
int responsibility_spawnattrs_setdisclaim(posix_spawnattr_t *attrs, int disclaim);
pid_t responsibility_get_pid_responsible_for_pid(pid_t pid);

int main(int argc, char **argv) {
	if (argc > 2 && !strcmp(argv[1], "exec-disclaimed")) {
		posix_spawnattr_t a;
		posix_spawnattr_init(&a);
		posix_spawnattr_setflags(&a, POSIX_SPAWN_SETEXEC);
		if (responsibility_spawnattrs_setdisclaim(&a, 1)) { perror("disclaim"); return 126; }
		pid_t p;
		int r = posix_spawnp(&p, argv[2], NULL, &a, argv + 2, environ);
		fprintf(stderr, "spawn %s: %s\n", argv[2], strerror(r));
		return 127;
	}
	if (argc > 1 && !strcmp(argv[1], "responsible")) {
		for (int i = 2; i < argc; i++) {
			pid_t pid = atoi(argv[i]);
			printf("%d %d\n", pid, kill(pid, 0) == 0 || errno == EPERM ? responsibility_get_pid_responsible_for_pid(pid) : 0);
		}
		return 0;
	}
	fprintf(stderr, "usage: proc exec-disclaimed <program> [args…] | proc responsible <pid>…\n");
	return 2;
}
