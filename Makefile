EXPERIMENT := experiments/s3-catalogue
COMPOSE := docker compose -p churchill-s3-experiment -f $(EXPERIMENT)/compose.yml

.PHONY: experiment-up experiment-seed experiment-test experiment-e2e experiment-down
experiment-up:
	$(COMPOSE) up --build -d app
experiment-seed:
	$(COMPOSE) run --rm seed
experiment-test:
	cd $(EXPERIMENT) && npm ci --no-audit --no-fund && npm run build && npm test && npm run test:integration
experiment-e2e:
	cd $(EXPERIMENT) && if [ -z "$$PLAYWRIGHT_CHROMIUM_EXECUTABLE" ]; then npx playwright install chromium; fi && npm run test:e2e
experiment-down:
	$(COMPOSE) down
