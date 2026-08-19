// NAS 账户存储：nas-accounts.json 持久化，支持管理界面增删
// 条目结构：{ id, name, host, user, password, createdAt }
//   name 备注名；host 服务地址；user/password 账户凭据（list() 不外泄 password）
// 令牌可绑定账户（accountId）：持该令牌的会话用所绑定账户登录 DSM，继承其 File Station 权限
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

export class AccountStore {
  /** @param {string} file nas-accounts.json 路径；文件不存在时从空表开始 */
  constructor(file) {
    this.file = file;
    /** @type {Map<string, {id:string, name:string, host:string, user:string, password:string, createdAt:string}>} */
    this.accounts = new Map();
    try {
      for (const e of JSON.parse(readFileSync(file, 'utf8'))) {
        if (e?.id) this.accounts.set(e.id, e);
      }
    } catch {
      /* 无文件或格式错误时从空表开始 */
    }
  }

  /** 对外展示用：去掉 password 的副本 */
  list() {
    return [...this.accounts.values()].map(({ password, ...rest }) => rest);
  }

  /** 内部用：完整条目（含 password） */
  get(id) {
    return this.accounts.get(id) || null;
  }

  /** 创建账户，四项必填，返回去掉 password 的副本 */
  create({ name, host, user, password }) {
    for (const [k, v] of Object.entries({ name, host, user, password })) {
      if (!String(v || '').trim()) throw new Error(`missing field: ${k}`);
    }
    const entry = {
      id: randomBytes(8).toString('hex'),
      name: String(name).trim(),
      host: String(host).trim(),
      user: String(user).trim(),
      password: String(password),
      createdAt: new Date().toISOString(),
    };
    this.accounts.set(entry.id, entry);
    this.save();
    const { password: _pw, ...pub } = entry;
    return pub;
  }

  remove(id) {
    const ok = this.accounts.delete(id);
    if (ok) this.save();
    return ok;
  }

  save() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify([...this.accounts.values()], null, 2));
    renameSync(tmp, this.file);
  }
}
