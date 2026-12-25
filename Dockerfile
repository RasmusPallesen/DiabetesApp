FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]
