FROM node:20-alpine
WORKDIR /app
COPY backend ./backend
COPY frontend ./frontend
ENV HOST=0.0.0.0 PORT=8787 DATA_FILE=/data/data.json SAVDOPOS_NO_OPEN=1
VOLUME /data
EXPOSE 8787
CMD ["node", "backend/app.js"]
