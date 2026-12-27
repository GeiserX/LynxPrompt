# Security Policy

## Reporting Security Issues

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, please use GitHub's private vulnerability reporting:

1. Go to https://github.com/GeiserX/LynxPrompt/security/advisories
2. Click "Report a vulnerability"
3. Fill out the form with details

We will respond within **48 hours** and work with you to understand and address the issue.

### What to Include

- Type of issue (e.g., XSS, SQL injection, authentication bypass)
- Full paths of affected source files
- Step-by-step instructions to reproduce
- Proof-of-concept or exploit code (if possible)
- Impact assessment and potential attack scenarios

### Supported Versions

| Version | Supported |
|---|---|
| 5.x | Yes, the newest release |
| 4.x | No. [UPGRADING.md](UPGRADING.md) leads to version 5 |

Only the newest release gets security updates.

## How LynxPrompt protects data

- **At rest.** File contents, paths and notes are sealed with AES-256-GCM before they go into the database. The key is not in the database. [spec/sealing.md](spec/sealing.md) has the format, and what stays readable, such as names, descriptions and email addresses.
- **Sign-in.** By email link, GitHub or Google. There are no passwords. An email link opens a page, and only its button signs in.
- **Access.** One table, [spec/access.json](spec/access.json), says who may do what. An admin inside the site cannot see the names or contents of private items. If you are not allowed to read an item, you get the same answer as for one that does not exist.
- **Tokens.** Sessions and tokens are stored as SHA-256 hashes. A token has a role, a scope and an expiry date.
- **Files.** A server and a client check paths, zips and sizes against [spec/paths.json](spec/paths.json) and [spec/archive.json](spec/archive.json). A client writes only to the places in [spec/install-paths.json](spec/install-paths.json).
- **The container.** It runs as an unprivileged user, with a read-only root file system and without capabilities. It holds only the server and the operator's commands. The database has its own network and no port on the machine.

## For people who run a server

1. Keep `DATA_ENCRYPTION_KEY` apart from the backups. See [Backup and restore](docs/backup.md).
2. Put a proxy with HTTPS in front, and set [`TRUSTED_PROXY`](docs/configuration.md#behind-a-proxy) to the right number.
3. Make sure that nobody reaches the port of the container around the proxy.
4. Run the newest release.

## Contact

For questions about security that are not vulnerabilities: security@lynxprompt.com
