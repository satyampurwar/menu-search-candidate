# The app image. You do not need it to do the exercise — `npm run dev` on the
# host is faster — but it is here if you would rather work in a container.
FROM node:22-slim

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ENV NODE_ENV=development
EXPOSE 3000
CMD ["npm", "run", "dev"]
