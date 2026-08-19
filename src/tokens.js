// MCP 访问令牌存储：nas-tokens.json 持久化，支持管理界面增删
// 条目结构：{ token, name, nasIp, accountId, createdAt }
//   name  成员/部门备注
//   nasIp 可选；绑定后持该 token 的会话强制路由到这台 NAS，忽略客户端 X-NAS-IP
//   accountId 可选；绑定 NAS 账户后持该 token 的会话用该账户登录 DSM，忽略客户端 X-NAS-* 头
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

export class TokenStore {
  /** @param {string} file nas-tokens.json 路径；文件不存在时从空表开始 */
  constructor(file) {
    this.file = file;
    /** @type {Map<string, {token:string, name:string, nasIp:string|null, accountId:string|null, createdAt:string}>} */
    this.tokens = new Map();
    try {
      for (const e of JSON.parse(readFileSync(file, 'utf8'))) {
        if (e?.token) this.tokens.set(e.token, { nasIp: null, accountId: null, ...e });
      }
    } catch {
      /* 无文件或格式错误时从空表开始 */
    }
  }

  list() {
    return [...this.tokens.values()];
  }

  get(token) {
    return this.tokens.get(token) || null;
  }

  /** 创建新令牌，返回完整条目（token 仅此处生成） */
  create({ name, nasIp = null, accountId = null }) {
    const entry = {
      token: randomBytes(32).toString('hex'),
      name: String(name || '').trim() || '未命名',
      nasIp: nasIp || null,
      accountId: accountId || null,
      createdAt: new Date().toISOString(),
    };
    this.tokens.set(entry.token, entry);
    this.save();
    return entry;
  }

  remove(token) {
    const ok = this.tokens.delete(token);
    if (ok) this.save();
    return ok;
  }

  save() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.list(), null, 2));
    renameSync(tmp, this.file);
  }
}
