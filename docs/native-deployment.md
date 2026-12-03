# 词途独立服务器部署

本方案使用 Node.js 24、PostgreSQL 16 和 systemd。词途使用独立账号、数据库、目录与端口；现有知序和 `/quiz` 保留。生产入口为 `https://<服务器域名或IP>/wordtrail/`。

当前四级包含311个单元、6201个目标词义，六级包含390个单元、7786个目标词义，广东专升本词书包含158个单元、3118个目标词义。跨词书去重后共8143个词条、8153个词义、24384条例句、5143节课程；补充前5073节课的ID和顺序保留。广东词书以2021高职英语课标词汇为基础。异音词采用当前义项的例句朗读，听辨题同时给出目标中文释义。同一词义会按不同技能、错题回练和间隔复习生成练习。发布信息从实际课程数据生成，`release.json` 按词书ID记录数量，打包及部署校验会核对这些统计。

## 路径和进程

| 用途 | 位置 |
| --- | --- |
| 后端发布目录 | `/opt/wordtrail/releases/<完整Git SHA>` |
| 后端当前版本 | `/opt/wordtrail/current`，原子替换的符号链接 |
| 独立Node运行时 | `/opt/wordtrail/runtime/node/bin/node` |
| 私有配置 | `/etc/wordtrail/wordtrail.env`，root所有，权限0600 |
| 前端发布目录 | `/var/www/wordtrail-release/<完整Git SHA>` |
| 前端当前版本 | `/var/www/wordtrail`，原子替换的符号链接 |
| 备份 | `/var/backups/wordtrail/<操作编号>`，目录0700 |
| API服务 | `wordtrail-api.service`，运行用户和组均为 `wordtrail` |
| API监听 | `127.0.0.1:3101` |
| 静态站监听 | 独立Nginx server，`127.0.0.1:8091` |
| PostgreSQL | 独立数据库 `wordtrail`，独立角色 `wordtrail` |

部署脚本不会修改其他应用的目录、数据库或服务，不写入Caddy/Nginx配置。首次安装和后续前端更新使用同一个发布入口。

## 一次性准备

由服务器管理员创建系统用户、独立数据库/角色、私有配置和上述运行时。已有环境直接复用。Node运行时应从可信Node24安装包或已验证的本机Node24副本复制至词途目录，不依赖知序运行时路径。

配置文件只需要以下变量。密码为占位示例，实际值在服务器私下生成；URL中的密码必须经过URL编码。文件不要进入Git、发布包、终端输出或聊天记录。

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=3101
APP_ORIGIN=https://<服务器域名或IP>
APP_BASE_PATH=/wordtrail
DATABASE_URL=postgresql://wordtrail:<URL编码后的密码>@127.0.0.1:5432/wordtrail
```

`APP_ORIGIN` 必须与用户访问的HTTPS源一致，不带路径。独立登录使用HttpOnly、Secure、SameSite=Lax会话cookie；会话随机token的散列保存在PG中，无需 `SESSION_SECRET`。独立词途账号不复用知序账号。

服务器需要 `bash`、`curl`、`flock`、`runuser`、`tar`、`npm` 和PG16的 `psql/pg_dump/pg_restore`。root通过本机postgres系统用户临时创建和删除恢复验证库；应用角色不需要创建数据库权限。确认 `3101/8091` 未被其他服务占用。

systemd从0600配置文件读取环境后，以wordtrail用户启动Node；发布代码归root所有。默认 `MemoryHigh=256M`、`MemoryMax=384M`，四路密码散列的内存也计入服务限制。启动不自动迁移数据库。

## 构建和包结构

在经过审查、测试并提交的源代码版本上构建，构建提交必须与打包提交一致：

```sh
npm ci
npm test
npm run build
node scripts/package-native.mjs ../wordtrail-native.tar.gz
```

发布包根目录应包含：

```text
RELEASE                         # 完整40位Git SHA
RELEASE-SHA256SUMS               # 全包文件校验表，不包含自身
package.json
package-lock.json
server/native.mjs
server/postgres.mjs
postgres/*.sql
shared/
content/catalog.json
deploy/                         # 本文的发布/备份/服务文件
dist/public/index.html
dist/public/app.js
dist/public/style.css
dist/public/vendor.js
dist/public/vendor.css
dist/public/sw.js
dist/public/icon.svg
dist/public/manifest.webmanifest
dist/public/release.json
dist/public/SHA256SUMS           # 独立前端校验表
```

包中不应含 `.env`、`.git`、`.local`、`node_modules` 或任何私有文件。外部 `.sha256` 文件用于核对传输完整性；可信来源和代码审查仍是发布依据。

## 首次上线和全量更新

将包及校验文件上传到词途自己的暂存目录。先核对包哈希，再解压可信包。以下命令在服务器上由root执行；`<sha>` 替换为本次提交。

```sh
cd /opt/wordtrail/incoming
sha256sum -c wordtrail-native.tar.gz.sha256
mkdir -p unpack-<sha>
tar --no-same-owner --no-same-permissions -xzf wordtrail-native.tar.gz -C unpack-<sha>
bash unpack-<sha>/deploy/release.sh unpack-<sha> --migrate
```

第一次使用 `--migrate`。后续只有已审查、需要执行的新迁移才加此标志；不加标志时脚本要求新旧 `postgres/` 完全一致。迁移命令为 `node server/postgres.mjs migrate`，与 `npm run migrate` 相同。迁移按事务执行、带迁移锁和内容校验，已应用文件不得改写。回滚服务需要旧版本兼容迁移后的结构，因此只在正常发布中加入向后兼容的迁移。

发布流程先校验所有包文件和前端文件哈希，保存旧前端及代理配置，安装锁定的生产依赖，再备份独立PG并执行真实恢复比对。验证通过后才执行显式迁移、切换后端链接、重启服务，检查数据库支持的 `/wordtrail/api/health` 返回 `{"ok":true}`，最后原子切换静态链接。发布目录以完整提交命名，不覆盖同一提交目录；修复版本使用新提交。

健康检查或链接切换失败时，脚本恢复之前的前端、后端链接和systemd单元；数据库中已发生的写入保留。首次部署失败会停止新服务并移除本次活动链接。失败的发布目录和备份保留用于排查。

首次API健康后，再由管理员审查并运行专用代理脚本：

```sh
python3 /opt/wordtrail/current/deploy/configure-proxy.py
```

该脚本由实际服务器配置适配，独立备份并校验Caddy和Nginx后reload。Caddy应先将 `/wordtrail/api/*` 原路径转发至3101，并用 `header_up X-Real-IP {remote_host}` 覆盖请求方提供的值；静态 `/wordtrail/*` 使用 `handle_path` 去掉前缀后转发至8091。Nginx的该独立server只监听回环接口，root为 `/var/www/wordtrail`。保留 `/quiz` 及其现有上游、入口和服务。

上线后验证公开首页、API、注册/登录、练习和刷新后进度恢复。再次检查 `/quiz` 的HTTP状态及原服务运行状态。代理脚本不是每次前端发布的必需步骤。

## 仅更新前端

使用相同包结构和新的提交，只更新样式、布局等前端文件时执行：

```sh
bash <新包解压目录>/deploy/release.sh <新包解压目录> --frontend-only
```

脚本要求当前API健康，且 `server/`、`shared/`、`content/`、`postgres/`、`package*.json` 的校验结果与正在运行的后端一致。词库或验证规则变化需全量发布。前端发布也备份并验证数据库，随后只切换静态链接，API不重启。前端版本在 `dist/public/release.json`；运行后端版本仍由 `/opt/wordtrail/current/RELEASE` 记录。

## 备份与真实恢复验证

手动备份并立即验证：

```sh
bash /opt/wordtrail/current/deploy/backup.sh --verify
```

重新验证某份已备份的数据：

```sh
bash /opt/wordtrail/current/deploy/backup.sh --verify-existing /var/backups/wordtrail/<备份编号>
```

备份使用PG导出的同一个一致性快照完成custom格式dump和基线计算。每张业务表按完整JSON行排序，流式计算行数和SHA256；因此备份过程中用户继续写入，不会造成基线与dump的时间差误报。基线与dump文件哈希保存在 `database-baseline.json`，不包含原始业务行。

验证会创建隔离数据库 `wordtrail_verify_<时间>_<随机值>`，恢复dump，并比较全部业务表的表名、行数与内容散列。成功结果写入 `database-verified.json`，最后删除隔离库。恢复验证不覆盖生产数据库；root直接打开dump，postgres系统用户无需读取0700备份目录。正常异常路径同样清理验证库；进程被强制杀死或机器断电后可能留下验证库，由管理员核对前缀和连接后清理。

每次发布备份还含旧前端压缩包、旧活动链接、旧systemd文件及原 `/etc/caddy`、`/etc/nginx` 副本。数据库和代理日志都保存在0700目录内，不在部署输出中展示连接串或密码。备份保留在同一磁盘只能处理逻辑错误；管理员还应将这些私有备份复制到独立存储，并按业务保留周期清理。脚本不自动删除历史发布或备份。

## 学习指标定时任务、管理员与兑换码

完整发布（非 `--frontend-only`）会在 API 健康后安装并启用 `wordtrail-metrics.service` 与 `wordtrail-metrics.timer`。定时器每天 00:20（中国时间，即 16:20 UTC）运行，重新计算最近 3 个已结束日的指标，重复运行结果一致，错过的运行会在开机后补上。发布失败或执行 `rollback.sh` 时，定时器恢复到上一次记录的版本；上一版本没有它则停用并删除。

服务器已经应用 `postgres/0005_metrics.sql` 和 `postgres/0006_entitlements.sql`。本次词库发布不增加迁移；部署前逐文件核对生产迁移SHA与新包一致，使用不带 `--migrate` 的完整发布。首次安装仍须迁移，新服务启动时会检查相关表和 `role` 字段。

```sh
# 首次回填最近 60 天的指标
node --env-file=/etc/wordtrail/wordtrail.env /opt/wordtrail/current/scripts/compute-metrics.mjs --days 60
# 设置管理员（可访问「我的」页的「数据」入口）
node --env-file=/etc/wordtrail/wordtrail.env /opt/wordtrail/current/scripts/set-role.mjs <邮箱> admin
# 生成兑换码，明文只在这次输出中显示，库里只保存摘要
node --env-file=/etc/wordtrail/wordtrail.env /opt/wordtrail/current/scripts/redeem-codes.mjs --book cet6 --count 20 --days 365
# 查看定时器
systemctl list-timers wordtrail-metrics.timer --no-pager
journalctl -u wordtrail-metrics.service -n 50 --no-pager
```

新增的表只追加，回退到旧版本不会删除它们，旧版本也不会使用它们。

## 回退与恢复

手动回退一份发布记录中的前端和后端：

```sh
bash /opt/wordtrail/current/deploy/rollback.sh /var/backups/wordtrail/release-<编号>
```

回退要求上一版目录仍存在且前端校验通过，不改数据库或代理。不要在回退时直接用旧dump覆盖仍在写入的数据库。若业务数据需要恢复，先重新运行隔离恢复验证，停止词途API并保留现场dump，然后由管理员根据故障时点执行受控恢复；这类恢复会丢失所选备份之后的写入，需要单独确定恢复点。

```sh
systemctl status wordtrail-api.service --no-pager
journalctl -u wordtrail-api.service -n 100 --no-pager
curl --fail --max-time 5 http://127.0.0.1:3101/wordtrail/api/health
```

不要把私有配置内容、完整数据库dump或认证请求体粘贴到公开日志。常规发布通过文件和HTTP状态判断结果。
