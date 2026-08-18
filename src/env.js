// 简易 .env 加载（避免引入 dotenv 依赖）
export async function loadDotEnv() {
  try {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const envPath = fileURLToPath(new URL('../.env', import.meta.url));
    for (const line of readFileSync(envPath, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
  } catch {
    /* 无 .env 时使用真实环境变量 */
  }
}
