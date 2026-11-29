# 词途 API

所有接口都在应用路径下（默认 `/wordtrail`），请求和响应均为 JSON。下文路径省略这个前缀。

## 认证

两种方式等价，服务端使用同一个会话令牌（30 天有效）：

| 方式 | 适用 | 说明 |
| --- | --- | --- |
| Cookie `wordtrail_session` | 网页 | `HttpOnly; Secure; SameSite=Lax`，登录或注册后由服务端设置。 |
| `Authorization: Bearer <令牌>` | 原生客户端 | 令牌为 43 位 URL 安全字符。请求带了 `Authorization: Bearer` 头时只认这个头，格式错误不会回退到 Cookie。 |

**原生客户端取得令牌**：登录、注册、重置密码时加请求头 `X-Wordtrail-Client: native`。响应体多出 `token` 和 `expiresIn`（秒），且不再设置 Cookie。令牌请自行安全保存（系统钥匙串）。带此头的写请求不要求 `Origin` 头；网页请求仍必须带同源的 `Origin`。

**通用约定**

- 写请求（POST）网页端必须带与应用同源的 `Origin`。
- 每个响应都带 `X-Request-Id`，报问题时附上。
- 错误响应：`{"error":"中文说明"}`，状态码见各接口；限流返回 429 与 `Retry-After`。
- 请求体上限 2,000,000 字节，超出返回 413。
- 学习数据接口（`/api/state`、`/api/sync`、`/api/feedback`）还要求请求头 `X-Wordtrail-User: <用户ID>`，与登录账号不一致时返回 409。

## 运维

### `GET /api/health`
数据库可用时返回 `{"ok":true}`。无需登录。

### `POST /api/client-error`
前端错误上报，无需登录，按来源限流（10 分钟 20 次），按比例抽样存储（环境变量 `CLIENT_ERROR_SAMPLE_RATE`，默认 0.2）。
请求：`{"message":"…","stack":"…","path":"…"}`（只有 `message` 必填）。响应恒为 `{"ok":true}`。

## 账号

### `POST /api/auth/register`
请求：`{"email":"…","password":"…"}`（密码 8–128 位）。成功 201：`{"signedIn":true,"userId":"…","email":"…"}`。邮箱已注册 409。

### `POST /api/auth/login`
请求同上。成功 200：`{"signedIn":true,"userId":"…","email":"…"}`。邮箱或密码错误 401。

### `POST /api/auth/logout`
注销当前会话。响应：`{"signedIn":false,"userId":null}`。

### `POST /api/auth/forgot`
请求：`{"email":"…"}`。无论邮箱是否注册都返回 `{"ok":true}`；有账号时发送 30 分钟有效的一次性链接。每个邮箱每小时 3 次。

### `POST /api/auth/reset`
请求：`{"token":"…","password":"…"}`。成功后注销该账号的所有会话并登录，响应同登录。链接无效或过期 400。

### `POST /api/auth/verify`
请求：`{"token":"…"}`。成功：`{"verified":true}`。

### `GET /api/session`
任何人可调。响应：`{"signedIn":bool,"userId":…,"email":…,"emailVerified":bool,"role":"user|admin","entitlements":[…],"version":…,"storage":…}`。

### `POST /api/account/verify-email`
需登录。重发验证邮件：`{"sent":true,"verified":false}`；已验证时 `{"sent":false,"verified":true}`。

### `POST /api/account/password`
需登录。请求：`{"current":"…","password":"…"}`。成功：`{"ok":true,"signedOut":<其他设备数>}`。

### `GET /api/account/sessions`
需登录。登录设备：`{"sessions":[{"id","device","createdAt","lastSeenAt","current"}]}`。

### `POST /api/account/sessions/revoke`
需登录。请求：`{"id":"…"}`。响应：`{"ok":true,"current":bool}`。设备不存在 404。

## 学习数据

### `GET /api/state[?cursor=…]`
需登录。返回 `{"userId","events":[…],"nextCursor":…,"drafts":[…]}`。不带 `cursor` 时从账号快照开始；`nextCursor` 非空时用它继续取下一页（每页最多 1000 条）。游标无效 400（`BAD_CURSOR`）。

### `POST /api/sync`
需登录。请求：`{"events":[…最多200],"drafts":[…最多100]}`。响应：`{"userId","accepted":[事件ID],"drafts":[…],"syncedAt"}`。记录按 ID 去重，重复提交安全。
付费词书（`access` 为 `premium`）里，账号没有有效权益时，未解锁单元的「课程 / 挑战完成」记录不会保存：它们仍出现在 `accepted` 里（客户端不再重试），同时列在响应的 `refused`（记录 ID 数组，没有被拒记录时不返回该字段）。作答、设置、复习、摸底和收藏记录不受影响。

### `POST /api/feedback`
需登录。请求：`{"id":"…","qid":"…","message":"…"}`（最多 1000 字）。响应：`{"userId","ok":true}`。

## 权益与兑换码

### `GET /api/entitlements`
需登录。未过期的权益：`{"entitlements":[{"bookId","source","grantedAt","expiresAt"}]}`，`expiresAt` 为 `null` 表示长期有效。

### `POST /api/redeem`
需登录，每账号 15 分钟 10 次。请求：`{"code":"XXXX-XXXX-XXXX"}`（不区分大小写，连字符和空格可省）。
成功：`{"redeemed":true,"bookId","expiresAt","entitlements":[…]}`；已有的权益会在剩余时间上顺延。
失败：400 兑换码无效、已用完或已过期；409 本账号已兑换过这个码。

访问规则只在 `shared/entitlements.mjs` 里定义：`books.json` 里 `access` 为 `premium` 的词书，所有人可学第一单元，其余单元需要有效权益；缺省或 `free` 为免费。

## 数据（仅管理员）

### `GET /api/metrics[?days=30]`
需登录且 `role` 为 `admin`，否则 403。`days` 为 1–365。
响应：`{"days":[每日指标],"questions":[题目质量],"minQuestionAttempts":5,"rangeDays":30}`。

每日指标字段：`day, dau, newUsers, activatedUsers, lessons, studyMinutes, attempts, activationRate, d1, d7, d30, listeningSkipRate, reviewCompletionRate`（比率分母为 0 时为 `null`）。日期按中国时间（UTC+8）划分。
题目质量字段：`qid, attempts, firstAttempts, firstCorrectRate, averageSeconds, wrongOptions:[{option,share}]`；只列首答不少于 `minQuestionAttempts` 次的题目，按首次正确率从低到高。

## 静态资源

`GET /`、`/app.js`、`/style.css`、`/sw.js`、`/catalog/index.json` 及带哈希的 `/catalog/<分片>.<哈希>.json` 等，无需登录。带哈希的分片可永久缓存。
