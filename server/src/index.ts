import { createApp } from './app.js';

// Emergency CLI helper: `node dist/index.js reset-password [username] <new-password>`
if (process.argv[2] === 'reset-password') {
  const hasUsername = process.argv.length >= 5;
  const username = hasUsername ? process.argv[3] : undefined;
  const newPass = hasUsername ? process.argv[4] : process.argv[3];
  if (!newPass || newPass.length < 6) {
    console.error('用法: node dist/index.js reset-password [用户名] <至少6位的新密码>');
    process.exit(1);
  }
  const instance = createApp();
  try {
    const updated = instance.services.auth.resetPasswordSyncCli(newPass, username);
    console.log(`账号 "${updated.username}" 密码已成功重置（如曾被禁用已一并解禁），旧登录会话已全部失效。`);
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
