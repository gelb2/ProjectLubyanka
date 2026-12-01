FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git openssh-server openssh-client && rm -rf /var/lib/apt/lists/*
RUN useradd -m -s /bin/sh controller && usermod -p x controller && useradd -m -s /bin/sh observer && mkdir -p /run/sshd
