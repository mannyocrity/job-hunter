PYTHON := backend/.venv/Scripts/python.exe
RUFF := backend/.venv/Scripts/ruff.exe
PRECOMMIT := backend/.venv/Scripts/pre-commit.exe
DETECT_SECRETS := backend/.venv/Scripts/detect-secrets.exe

.PHONY: help lint lint-backend lint-frontend \
        format format-backend format-frontend \
        format-check format-check-backend format-check-frontend \
        secrets-scan precommit-install precommit-run

help:
	@echo "lint                  - lint backend + frontend (no changes made)"
	@echo "lint-backend          - ruff check backend/"
	@echo "lint-frontend         - eslint frontend/"
	@echo "format                - auto-fix + reformat backend + frontend"
	@echo "format-backend        - ruff check --fix + ruff format backend/"
	@echo "format-frontend       - eslint --fix + prettier --write frontend/"
	@echo "format-check          - check formatting only, no changes (used in CI/hook)"
	@echo "secrets-scan          - run detect-secrets against the current baseline"
	@echo "precommit-install     - install the git pre-commit hook"
	@echo "precommit-run         - run all pre-commit hooks against the whole repo"

lint: lint-backend lint-frontend

lint-backend:
	$(RUFF) check backend

lint-frontend:
	cd frontend && npm run lint

format: format-backend format-frontend

format-backend:
	$(RUFF) check --fix backend
	$(RUFF) format backend

format-frontend:
	cd frontend && npm run lint:fix && npm run format

format-check: format-check-backend format-check-frontend

format-check-backend:
	$(RUFF) format --check backend

format-check-frontend:
	cd frontend && npm run format:check

secrets-scan:
	$(DETECT_SECRETS) scan --baseline .secrets.baseline

precommit-install:
	$(PRECOMMIT) install

precommit-run:
	$(PRECOMMIT) run --all-files
