# Contributing to LynxPrompt

First off, thank you for considering contributing to LynxPrompt! 🎉

## 🚀 Quick Start

1. Fork the repository
2. Clone your fork: `git clone https://github.com/YOUR_USERNAME/LynxPrompt.git`
3. Install the dependencies: `npm install`
4. Start PostgreSQL and the server, as in [docs/development.md](docs/development.md)

## 📋 Development Workflow

### Branch Naming

- `feature/` - New features
- `fix/` - Bug fixes
- `docs/` - Documentation updates
- `refactor/` - Code refactoring
- `test/` - Test additions/updates

### Commit Messages

We follow [Conventional Commits](https://www.conventionalcommits.org/):

```
type(scope): description

[optional body]

[optional footer]
```

Types: `feat`, `fix`, `docs`, `style`, `refactor`, `test`, `chore`

Examples:

- `feat(cli): show the changes of one item line by line`
- `fix(web): keep the draft when a save fails`
- `docs(readme): update installation instructions`

### Pull Requests

1. Create a feature branch from `main`
2. Make your changes
3. Run tests: `npm test`
4. Run linting: `npm run lint` and the type check: `npm run typecheck`
5. Submit a PR with a clear description

## 🧪 Testing

```bash
# Run all tests
npm test

# Run tests with UI
npm run test:ui

# Run with coverage
npm run test:coverage
```

## 📁 Project Structure

```
src/
├── app/              # The pages, and the routes of the API
├── components/       # What the pages show
├── lib/              # Code of the pages that runs in the browser too
├── server/           # The server and the commands of the operator
└── proxy.ts          # The addresses that are served
cli/                  # The lynxprompt CLI (npm package)
packages/core/        # Rules that the server and the clients share
packages/client/      # The client that the CLI, the editor extension and the Action use
packages/shared/      # Tables of 4.x for the tests of the import
spec/                 # The contract of version 5: API, files, places, tracking
prisma/               # The database, and the four schemas of 4.x for the tests of the import
tests/                # Vitest tests for the app
```

## 🎨 Code Style

- We use ESLint and Prettier for code formatting
- Run `npm run format` to format code
- Run `npx eslint src --fix` to fix linting issues

## 📝 Adding an agent

1. Add its places to `spec/install-paths.json`, with the page of the vendor that names them in `source`
2. Run `npx vitest run tests/spec tests/core tests/client`

## 🐛 Reporting Bugs

Please use the GitHub issue tracker with:

- Clear description
- Steps to reproduce
- Expected vs actual behavior
- Screenshots if applicable

## 💡 Feature Requests

Open an issue with:

- Clear use case
- Proposed solution
- Alternatives considered

## 📜 Code of Conduct

Be respectful and inclusive. We follow the [Contributor Covenant](https://www.contributor-covenant.org/).

## 📄 License

By contributing, you agree that your contributions will be licensed under the GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later).
