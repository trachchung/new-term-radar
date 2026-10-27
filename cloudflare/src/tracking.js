export const TRACKING_KEY = 'settings/tracking-sources.json';
const badNames = new Set(['__proto__','constructor','prototype']);
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
export function publicSitemap(value) {
  if (typeof value !== 'string' || value.length > 2048) throw Error('sitemap 地址过长或格式不正确');
  let url; try { url = new URL(value); } catch { throw Error('请输入完整的 HTTPS sitemap 地址'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443') || !host.includes('.') || /[\[\]:]/.test(host) || /^\d+(\.\d+)*$/.test(host) || /(^|\.)(localhost|local|internal|test|invalid|home|lan)$/.test(host) || host.endsWith('.arpa')) throw Error('sitemap 必须是公共网站的 HTTPS 地址，不支持内网或带密码的地址');
  return url.href;
}
export function sanitizeSources(input) {
  if (!plain(input) || Object.keys(input).some(k => !['sitemaps','x_accounts'].includes(k)) || !plain(input.sitemaps) || !plain(input.x_accounts)) throw Error('跟踪源格式不正确');
  if (Object.keys(input.sitemaps).length > 50) throw Error('最多保存 50 个 sitemap 来源');
  const sitemaps = Object.create(null);
  for (const [id, site] of Object.entries(input.sitemaps)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) || badNames.has(id)) throw Error('来源标识需为 1–64 位字母、数字、点、下划线或短横线，以字母或数字开头');
    if (!plain(site) || Object.keys(site).some(k => !['index','pause','shards','strip_locale','enabled'].includes(k))) throw Error('sitemap 字段不正确');
    const pause = site.pause ?? 3;
    if (typeof pause !== 'number' || !Number.isFinite(pause) || pause < 1 || pause > 30) throw Error('请求间隔必须在 1–30 秒之间');
    if (site.enabled !== undefined && typeof site.enabled !== 'boolean') throw Error('启用状态必须为布尔值');
    if (site.strip_locale !== undefined && typeof site.strip_locale !== 'boolean') throw Error('多语言去重状态必须为布尔值');
    const item = {index:publicSitemap(site.index), pause, strip_locale:site.strip_locale ?? false, enabled:site.enabled ?? true};
    if (site.shards) {
      if (typeof site.shards !== 'string' || site.shards.length > 256) throw Error('分片过滤表达式最多 256 字符');
      try { new RegExp(site.shards); } catch { throw Error('分片过滤表达式无效'); }
      item.shards = site.shards;
    }
    sitemaps[id] = item;
  }
  const x_accounts = {};
  if (Object.keys(input.x_accounts).some(k => !['labs','bloggers'].includes(k))) throw Error('X 账号分组不正确');
  for (const group of ['labs','bloggers']) {
    const values = input.x_accounts[group] ?? [];
    if (!Array.isArray(values) || values.some(x => typeof x !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(x))) throw Error('X 账号只填用户名，不含 @ 或网址，最多 15 个字符');
    x_accounts[group] = [...new Set(values)];
  }
  if (x_accounts.labs.length + x_accounts.bloggers.length > 100) throw Error('最多跟踪 100 个 X 账号');
  return {sitemaps, x_accounts};
}
export async function sourceConfig(env, base) {
  const obj = await env.STATE.get(TRACKING_KEY);
  const sources = obj ? sanitizeSources(JSON.parse(await obj.text()).sources) : sanitizeSources({sitemaps:base.sitemaps ?? {},x_accounts:base.x_accounts ?? {}});
  return {sources, revision:obj?.etag ?? 'default', updatedAt:obj?.uploaded?.toISOString() ?? null};
}
export async function trackingApi(request, env, base) {
  const reply = (body,status=200) => Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  try {
    const current = await sourceConfig(env,base);
    if (request.method === 'GET') return reply(current);
    if (request.method !== 'PUT') return reply({error:'只支持 GET 或 PUT'},405);
    if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') return reply({error:'需要 application/json'},415);
    const reader=request.body?.getReader();if(!reader)return reply({error:'缺少配置内容'},400);
    const chunks=[];let size=0;
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>32768){await reader.cancel();return reply({error:'配置最多 32 KiB'},413);}chunks.push(value);}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    let body,sources;
    try {body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));sources=sanitizeSources(body.sources);}catch(error){return reply({error:error instanceof SyntaxError?'JSON 格式不正确':error.message},400);}
    if (body.revision !== current.revision) return reply({error:'配置已在其他页面更新，请重新读取后再保存，避免覆盖。'},409);
    const encoded=JSON.stringify({sources,updatedAt:new Date().toISOString()});
    const options={onlyIf:current.revision==='default'?new Headers({'If-None-Match':'*'}):{etagMatches:current.revision},httpMetadata:{contentType:'application/json'}};
    const saved=await env.STATE.put(TRACKING_KEY,encoded,options);
    if(!saved)return reply({error:'配置已更新，请重新读取后再保存。'},409);
    return reply({sources,revision:saved.etag,updatedAt:saved.uploaded.toISOString()});
  } catch {return reply({error:'读取或保存配置失败，请稍后重试。'},503);}
}
