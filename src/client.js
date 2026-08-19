// Synology DSM Web API 客户端：API 发现、认证、请求封装、错误码映射

const COMMON_ERRORS = {
  100: 'Unknown error',
  101: 'No parameter of API, method or version',
  102: 'The requested API does not exist',
  103: 'The requested method does not exist',
  104: 'The requested version does not support the functionality',
  105: 'The logged in session does not have permission',
  106: 'Session timeout',
  107: 'Session interrupted by duplicated login',
  119: 'SID not found',
};

// 各 API 专属错误码（按官方文档整理，覆盖常见值）
const API_ERRORS = {
  'SYNO.API.Auth': {
    400: 'No such account or incorrect password',
    401: 'Account disabled',
    402: 'Permission denied',
    403: '2-step verification code required',
    404: 'Failed to authenticate 2-step verification code',
  },
  'SYNO.FileStation.List': {
    400: 'Invalid parameter of file operation',
    401: 'Unknown error of file operation',
    402: 'System is too busy',
    403: 'Invalid user does this file operation',
    404: 'Invalid group does this file operation',
    405: 'Invalid user and group does this file operation',
    406: "Can't get user/group information from the account server",
    407: 'Operation not permitted',
    408: 'No such file or directory',
    409: 'Non-supported file system',
    410: 'Failed to connect internet-based file system (e.g. CIFS)',
    411: 'Read-only file system',
    412: 'Filename too long in the non-encrypted file system',
    413: 'Filename too long in the encrypted file system',
    414: 'File already exists',
    415: 'Disk quota exceeded',
    416: 'No space left on device',
    417: 'Input/output error',
    418: 'Illegal name or path',
    419: 'Illegal file name',
    420: 'Illegal file name on FAT file system',
    421: 'Device or resource busy',
    599: 'No such task of the file operation',
  },
  'SYNO.FileStation.Search': {
    400: 'Invalid parameter of file operation',
    401: 'Unknown error of file operation',
    402: 'System is too busy',
    403: 'Invalid user does this file operation',
    407: 'Operation not permitted',
    408: 'No such file or directory',
    414: 'File already exists',
    416: 'No space left on device',
    417: 'Input/output error',
  },
};

// 与 List 共用错误码的 API
for (const api of [
  'SYNO.FileStation.Info',
  'SYNO.FileStation.CreateFolder',
  'SYNO.FileStation.Rename',
  'SYNO.FileStation.CopyMove',
  'SYNO.FileStation.Delete',
  'SYNO.FileStation.Upload',
  'SYNO.FileStation.Download',
  'SYNO.FileStation.BackgroundTask',
]) {
  API_ERRORS[api] = API_ERRORS['SYNO.FileStation.List'];
}

export class SynologyApiError extends Error {
  constructor(api, code, errors) {
    const specific = errors?.map((e) => `${e.path || ''}: ${describeError(api, e.code)}`).join('; ');
    const message = specific || describeError(api, code);
    super(`${api} failed (code ${code}): ${message}`);
    this.api = api;
    this.code = code;
    this.errors = errors;
  }
}

function describeError(api, code) {
  return API_ERRORS[api]?.[code] || COMMON_ERRORS[code] || `Unknown error code ${code}`;
}

export class SynologyClient {
  /**
   * @param {object} opts
   * @param {string} opts.host  DSM 地址，如 http://192.168.0.196:5000
   * @param {string} opts.user
   * @param {string} opts.password
   */
  constructor({ host, user, password }) {
    if (!host) throw new Error('SYNOLOGY_HOST is required');
    this.host = host.replace(/\/+$/, '');
    this.user = user;
    this.password = password;
    this.sid = null;
    this.apiInfo = null;
  }

  /** 通过 SYNO.API.Info 发现各 API 的 path 与版本 */
  async discover(apis) {
    const query = encodeURIComponent(apis.join(','));
    const url = `${this.host}/webapi/query.cgi?api=SYNO.API.Info&version=1&method=query&query=${query}`;
    const res = await fetch(url);
    const json = await res.json();
    if (!json.success) throw new SynologyApiError('SYNO.API.Info', json.error?.code ?? -1, json.error?.errors);
    this.apiInfo = json.data;
    return this.apiInfo;
  }

  entryFor(api) {
    const entry = this.apiInfo?.[api];
    if (!entry) throw new Error(`API ${api} not found; call discover() first`);
    return entry;
  }

  /** 登录获取 sid */
  async login() {
    const params = new URLSearchParams({
      api: 'SYNO.API.Auth',
      version: '3',
      method: 'login',
      account: this.user,
      passwd: this.password,
      session: 'FileStation',
      format: 'sid',
    });
    const res = await fetch(`${this.host}/webapi/auth.cgi?${params}`);
    const json = await res.json();
    if (!json.success) throw new SynologyApiError('SYNO.API.Auth', json.error?.code ?? -1, json.error?.errors);
    this.sid = json.data.sid;
    return this.sid;
  }

  async logout() {
    if (!this.sid) return;
    const params = new URLSearchParams({
      api: 'SYNO.API.Auth',
      version: '1',
      method: 'logout',
      session: 'FileStation',
      _sid: this.sid,
    });
    await fetch(`${this.host}/webapi/auth.cgi?${params}`).catch(() => {});
    this.sid = null;
  }

  /** 会话失效错误码：超时 / 重复登录互踢 / SID not found */
  static SESSION_ERRORS = new Set([106, 107, 119]);

  /**
   * 透明重登录包装：会话失效时自动重新登录并重试一次，调用方无感
   * @param {() => Promise<T>} fn 内部使用 this.sid 的一次请求
   */
  async withReauth(fn) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof SynologyApiError && SynologyClient.SESSION_ERRORS.has(e.code) && this.sid) {
        this.sid = null;
        await this.login();
        return await fn();
      }
      throw e;
    }
  }

  /**
   * 通用 GET 请求（自动处理会话失效重试）
   * @param {string} api     如 SYNO.FileStation.List
   * @param {string|number} version
   * @param {string} method  如 list
   * @param {object} params  其余查询参数
   */
  async get(api, version, method, params = {}) {
    return this.withReauth(async () => {
      const entry = this.entryFor(api);
      const qs = new URLSearchParams({ api, version: String(version), method });
      for (const [k, v] of Object.entries(params)) {
        if (v === undefined || v === null) continue;
        qs.set(k, String(v));
      }
      if (this.sid) qs.set('_sid', this.sid);
      const res = await fetch(`${this.host}/webapi/${entry.path}?${qs}`);
      const json = await res.json();
      if (!json.success) throw new SynologyApiError(api, json.error?.code ?? -1, json.error?.errors);
      return json.data;
    });
  }

  /**
   * 便捷方法：确保已发现并登录（供 MCP 工具与测试共用）
   */
  async connect() {
    if (!this.apiInfo) {
      await this.discover([
        'SYNO.API.Info',
        'SYNO.FileStation.List',
        'SYNO.FileStation.Info',
        'SYNO.FileStation.Search',
        'SYNO.FileStation.CreateFolder',
        'SYNO.FileStation.Rename',
        'SYNO.FileStation.CopyMove',
        'SYNO.FileStation.Delete',
        'SYNO.FileStation.Upload',
        'SYNO.FileStation.Download',
        'SYNO.FileStation.Compress',
        'SYNO.FileStation.Extract',
        'SYNO.FileStation.BackgroundTask',
      ]);
    }
    if (!this.sid) await this.login();
    return this;
  }
}

/** 从环境变量创建并连接客户端 */
export async function connectFromEnv(env = process.env) {
  const client = new SynologyClient({
    host: env.SYNOLOGY_HOST,
    user: env.SYNOLOGY_USER,
    password: env.SYNOLOGY_PASSWORD,
  });
  await client.connect();
  return client;
}
