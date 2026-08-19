// 会话失效自动重登录测试：模拟 sid 过期，验证透明重登与重试
import { SynologyClient } from '../src/client.js';

const client = new SynologyClient({
  host: process.env.SYNOLOGY_HOST,
  user: process.env.SYNOLOGY_USER,
  password: process.env.SYNOLOGY_PASSWORD,
});
await client.connect();
const oldSid = client.sid;

// 模拟会话失效
client.sid = 'expired-invalid-sid';
const data = await client.get('SYNO.FileStation.List', 2, 'list_share', { limit: 5 });
if (!data.shares) throw new Error('re-auth failed: no shares returned');
if (client.sid === 'expired-invalid-sid' || client.sid === oldSid) throw new Error('sid was not renewed');
console.log(`✔ sid 失效后自动重登录成功，新 sid=${client.sid.slice(0, 8)}...，shares=${data.shares.length}`);

await client.logout();
console.log('通过');
