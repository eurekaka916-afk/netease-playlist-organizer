// 中转服务地址。本地开发自动匹配当前访问主机（兼容电脑 127.0.0.1 与手机同 WiFi 局域网联调）；部署到线上时由 pages.yml 替换为线上 https 地址。
const host = typeof location !== "undefined" && location.hostname ? location.hostname : "127.0.0.1";
export const DEFAULT_RELAY_URL = `http://${host}:8787`;
