# Grok 每日关键词报告上传说明

把下面说明交给具备定时执行和 HTTPS 请求能力的 Grok/自动化运行环境。仅聊天或不能发起外部请求的任务无法自行上传，不能把“已整理报告”当作上传成功。

## 任务

每天抓取一次有价值的新关键词，整理 Markdown 报告，然后上传到新词雷达。执行时间由用户在 Grok/自动化环境中设置，使用 Asia/Shanghai 时区。

报告至少包含：关键词、产品/模型/项目名称、发现时间、原始来源链接、关注理由。区分真实来源数据与推测；没有可靠数据时不要编造搜索量、增长率或“热门”。优先保留可核查的官方发布、项目链接和原帖。没有高质量新词时如实说明，不凑数。

建议 Markdown：

```markdown
## Grok 每日关键词观察

### 本期值得关注

| 关键词 | 项目/产品 | 发现时间（北京时间） | 来源链接 | 为什么值得关注 |
|---|---|---|---|---|
| 示例词（请替换为实际数据） | 实际项目 | YYYY-MM-DD HH:mm | https://实际来源 | 有证据的判断 |

### 持续观察

列出旧词的新进展，注明数据时间。没有新进展则写明。

### 数据范围与限制

说明抓取范围、失败的数据源、哪些判断尚待验证。
```

## 凭据

用户把独立上传令牌配置为运行环境的秘密变量 `RADAR_UPLOAD_TOKEN`。这是 Cloudflare `UPLOAD_TOKEN` 的同一值。

- 不索要、打印、复述令牌，不把它放在报告、代码、URL、聊天或文件里。
- 不需要 Cloudflare API token、GitHub token 或网页访问密码 VIEW_TOKEN。
- 上传令牌只有 Grok 报告写入权限，不能查看私有报告、运行雷达、覆盖已有文件或指定 R2 路径。
- 在 Grok 的定时任务界面无法安全注入秘密变量时，改用支持 secret 的外部自动化环境，不把令牌写进任务提示词。

## 上传协议

`POST https://radar.9180.net/api/upload`

请求头：

```text
Authorization: Bearer <从秘密变量读取的 RADAR_UPLOAD_TOKEN>
Content-Type: application/json
User-Agent: grok-radar-uploader/1.0
```

JSON 只允许两个字段：

```json
{
  "date": "2026-10-22",
  "markdown": "## Grok 每日关键词观察\n\n这里填写完整的真实报告 Markdown。"
}
```

- `date` 可省略，默认服务器收到请求时的北京时间日期。显式填写时必须是真实日历日期 `YYYY-MM-DD`；回补历史报告时填写历史日期。
- `markdown` 必填，内容非空。整个 JSON 请求的 UTF-8 大小不能超过 256 KiB。
- 不要传入 batch、kind、路径或文件名。批次由服务器分配。
- 首次接入先向相同地址加 `?dry_run=1` 发同样请求。返回 HTTP 200、`saved: false` 表示验证通过且没有写入报告，再去掉参数正式上传。

正式成功返回 HTTP **201**，例如：

```json
{
  "ok": true,
  "saved": true,
  "source": "grok",
  "date": "2026-10-22",
  "batch": 1,
  "report_id": "2026-10-22-grok-1",
  "report_url": "/api/report?date=2026-10-22&kind=grok&batch=1"
}
```

报告存入私有 R2 桶 `new-term-radar-state`，路径为 `reports/YYYY-MM-DD/grok-1.md`、`grok-2.md` 等。日期内批次递增；并发上传也通过条件创建避免覆盖。与雷达日报 daily、来源更新 sources 独立保存。网页 https://radar.9180.net/ 可按日期、批次切换“Grok 关键词”。查看仍需用户自己的 VIEW_TOKEN，不应交给上传任务。

## Python 上传示例（无需第三方依赖）

秘密变量由运行环境注入。report.md 只保存报告正文，不包含令牌。

```python
import json
import os
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from urllib.request import Request, urlopen
from urllib.error import HTTPError

payload = json.dumps({
    "date": datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat(),
    "markdown": Path("report.md").read_text(encoding="utf-8"),
}, ensure_ascii=False).encode("utf-8")
request = Request(
    "https://radar.9180.net/api/upload",
    data=payload,
    method="POST",
    headers={
        "Authorization": "Bearer " + os.environ["RADAR_UPLOAD_TOKEN"],
        "Content-Type": "application/json",
        "User-Agent": "grok-radar-uploader/1.0",
    },
)
try:
    with urlopen(request, timeout=60) as response:
        result = json.load(response)
        if response.status != 201 or not result.get("saved"):
            raise SystemExit("上传结果未确认")
        # 只记录回执，不打印请求头、令牌或请求正文。
        print(json.dumps(result, ensure_ascii=False))
except HTTPError as error:
    raise SystemExit(f"上传失败，HTTP {error.code}，请按说明处理") from None
except OSError:
    raise SystemExit("网络异常，上传结果未知，请核对后再决定重试") from None
```

## 错误与重试

| HTTP | 含义 | 处理 |
|---|---|---|
| 400 | JSON、日期、正文或字段错误；或正文误含令牌 | 修正数据后再上传 |
| 401 | 上传令牌不正确，或误用了查看密码 | 由用户检查秘密变量，不回显令牌 |
| 403 | 可能被域名安全规则拦截 | 保留明确的 User-Agent，交给用户排查 |
| 405 / 415 | 请求方法 / 内容类型错误 | 使用 POST 和 application/json |
| 413 | 请求超过 256 KiB | 精简报告后再上传 |
| 503 | 上传令牌未配置、与查看密码相同，或 R2 写入失败 | 报告给用户排查，不盲目重试 |

**每次成功上传都会新增批次。接口不去重，也不会覆盖旧数据。** 网络超时后可能已保存；不要连续自动重试，先让用户查看该日期的 Grok 批次。再次上传可能产生内容重复的另一批次，但不会破坏之前的数据。

只有收到 HTTP 201 且 `saved: true` 才能宣告上传成功。回报 report_id、日期和批次即可，不泄露任何凭据。
