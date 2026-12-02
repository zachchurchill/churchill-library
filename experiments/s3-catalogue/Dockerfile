FROM node:24-alpine
WORKDIR /catalogue
RUN apk add --no-cache zip
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build
USER node
EXPOSE 3000 4001
CMD ["node", "--import", "tsx", "src/server.ts"]
