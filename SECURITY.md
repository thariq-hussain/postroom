# Security policy

Postroom holds API keys and social account tokens, and it can publish in its owner's name. We take reports seriously.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private vulnerability reporting instead: open the repository's
**Security** tab and choose **Report a vulnerability**. Include what you found, how to reproduce it, and what an
attacker could do with it.

You can expect an acknowledgement within a few days and a plan for a fix after we have confirmed the issue. We will
credit you in the release notes unless you would rather stay anonymous.

## Supported versions

Only the latest release on the `main` branch gets security fixes.

## Hardening your own install

- Keep `DRY_RUN=true` until you trust your setup, and keep the kill switch within reach.
- Use a long random `APP_SECRET` and a hashed `ADMIN_PASSWORD`. Never commit `.env`.
- Do not expose the web UI to the open internet without a layer in front of it, such as Tailscale, a VPN or an
  identity-aware proxy like Cloudflare Access. Only public media files are meant to be reachable without a login.
- Give each platform token the least access it needs, and rotate any key that has ever been pasted somewhere unsafe.
- Keep Docker images and the host up to date, and keep the nightly database backups somewhere safe.
