FROM node:22-bookworm-slim
RUN npm install --global @openai/codex@0.172.0 @anthropic-ai/claude-code@2.1.332 && npm cache clean --force
RUN mkdir -p /etc/ssl/certs && node -e "require('fs').writeFileSync('/etc/ssl/certs/ca-certificates.crt',require('tls').rootCertificates.join('\n'))"
