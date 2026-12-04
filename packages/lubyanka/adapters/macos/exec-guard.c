#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int main(int argc, char **argv) {
    const int status_fd = 3;
    if (argc < 2 || fcntl(status_fd, F_SETFD, FD_CLOEXEC) == -1)
        return 125;

    if (write(status_fd, "ARM\n", 4) != 4)
        return 125;

    execvp(argv[1], &argv[1]);
    const int launch_errno = errno;
    if (dprintf(status_fd, "ERR:%d\n", launch_errno) < 0)
        abort();
    return 125;
}
