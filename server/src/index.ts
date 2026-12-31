import { createApp } from './app.js';

// Emergency CLI helper: `node dist/index.js reset-password <new-password>`
if (process.argv[2] === 'reset-password') {
  const newPass = process.argv[3];
  if (!newPass || newPass.length < 6) {
    console.error('用法: node dist/index.js reset-password <至少6位的新密码>');
    process.exit(1);
  }
  const instance = createApp();
  try {
    instance.services.auth.setAdminPasswordSync(newPass);
    console.log('管理员主密码已成功重置，旧登录会话已全部失效。');
  } finally {
    instance.close();
  }
  process.exit(0);
}

const instance = createApp();
const server = instance.app.listen(instance.config.port, '0.0.0.0', () => {
  console.log(`[PartVault] Server running at http://0.0.0.0:${instance.config.port}`);
  console.log(`[PartVault] Data directory: ${instance.config.dataDir}`);
  console.log(`[PartVault] Streamable HTTP MCP endpoint: /mcp`);
});

function shutdown(signal: string): void {
  console.log(`[PartVault] Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    instance.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
