# 词库制作与发布

本流程把来源范围、词典参考、未审草稿和已发布课程分开保存。生成任务不会修改课程，自动复核不会产生人工审校记录。

已有草稿可用 `scripts/review-vocabulary-batch.mjs --input <批次.json> --limit 10 --state .local/vocabulary-review/state.json --max-requests 60 --max-tokens 250000` 只读复核；使用 `node --env-file=.local/content.env` 加载本机接口配置。也可用 `--ids a,b` 选择词条，不能与 `--limit` 同用。固定使用 deepseek-flash，默认并发3，现代复核分别保存元数据检查和英文盲审证据，结果均标记非人工审校。

复核可显式添加 `--max-cost-cny <批准额度> --cost-ledger <生成任务正在使用的同一账本路径>`。CNY状态绑定账本路径和批准上限，`--resume` 必须保留同一账本且不得提额；漏参数、换账本或账本缺失都会拒绝。内容哈希或复核协议变化时重审，旧结果保留在history；同哈希的error/invalid-review须加 `--retry-failed` 重试。费用估计快照与实际HTTP请求分开计数。

复核状态锁或费用账本锁已存在时一律停止，不按PID自动删除。若上次运行异常中断，先由操作人确认没有相关Node进程和在途请求，再手动清理对应 `.lock`，随后使用原状态与原账本续跑；不要通过改路径或新建账本恢复。

## 当前来源

- 四六级：2016 年官方大纲。PDF 声明 5418 个词目；两种解析器对词表全部 129 页逐页核对得到 5377 个可见主词目行，其中基础 4114 行、六级星标 1263 行。原声明与实际行数差 41，保留在来源元数据和逐页审计中，不补词凑数。去重词形数与主词目行数分别统计。
- 广东公共英语准备范围：教育部 2021 年高职专科英语课标附录，原表 3000 行，分组 2100 / 500 / 400。并列拼写、同形条目和词形备注保留。
- 广东 2027 年公共英语单科范围尚待取得当年的正式考试要求。`gd-upgrade-public-english-2027` 保持 pending/provisional，不能由课标引用自动变成已确认考纲。
- ECDICT：固定提交、完整 CSV 的 SHA-256 和 MIT 许可记录在来源档案中。仅作基础信息参考，不作为考试范围或审校完成的依据。

原始 PDF、CSV、私有接口配置和运行状态保存在 `.local/`，不进入 Git。结构化范围与来源哈希保存在 `content/scopes/`、`content/sources/`。相关派生词不混进主词目计数。

## 复现提取与导入

需要 Python 和 PyMuPDF；独立逐页审计另需 pypdf。使用来源档案指定的原始文件与哈希：

```powershell
python scripts/extract-vocabulary-scopes.py --audit
node scripts/import-dictionary.mjs .local/sources/ecdict.csv --commit <固定提交号>
node scripts/prepare-word-families.mjs
node scripts/validate-coverage.mjs --output .local/vocabulary-coverage.json
```

词典导入写入 `content/reference/`，状态为 reference，不进入课程。报告保留未匹配词形和重复记录。来源拼写异常保留原文，另列待处理意见，不静默改写。

词典参考同时保留右列词族候选的父引用。`cet-word-families.json` 保留2520条物理记录，待分类的关系不并入已审主词目覆盖分母。经原PDF核对，`baby boomer` 保留词间空格；`coup (d’état)` 的括号片段仅查询完整组合词，不独立生成。当前参考信息匹配8141条查询词形，另有11项未匹配，见 `content/quality/reference-gaps.json`。原12项缺口快照及映射候选仍保留，映射候选不改变来源拼写或发布状态。能查到参考资料不代表已经有可练习课程。

范围校验默认检查结构、来源引用与当前发布覆盖，允许制作过程中存在缺口。发布前另运行：

```powershell
node scripts/validate-coverage.mjs --require-spelling-coverage
```

严格命令在缺词或范围待确认时失败。词形匹配不等于对应义项、题目质量和人工审校均已完成；这些需要编排与审核门禁分别验证。

## 建立生成队列

```powershell
node scripts/generate-vocabulary.mjs --queue-only --state .local/vocabulary-generation/run-01/state.json
```

队列去重三本书共用的词条，保留来源行、书别、义项提示和风险清单。已有已发布内容和其他草稿不重复生成。同形异义、多义选择、大小写歧义及来源拼写疑点需要单独复核，不能仅凭拼写相同判为完成。

接口配置仅放在本机 `.local/content.env`，使用 `WORDTRAIL_AI_URL`、`WORDTRAIL_AI_KEY`、`WORDTRAIL_AI_MODEL`、`WORDTRAIL_AI_REVIEW_MODEL`。当前生成与独立复核均采用 deepseek-flash。勿将实际密钥写入文档、前端、队列清单或运行日志。

```powershell
node --env-file=.local/content.env scripts/generate-vocabulary.mjs --input .local/vocabulary-generation/run-01/queue.json --state .local/vocabulary-generation/run-01/state.json --limit 100 --concurrency 6 --max-requests 1000 --max-tokens 2000000
```

中断后使用同一队列、状态目录和输出目录，加 `--resume`；需要返修失败项时再加 `--retry-failed`。先检查试产质量和实际 usage，再扩大限额。请求数、已返回 tokens、并发预留量、失败和待处理清单均独立保存；缺失 usage 按预留量保守记账。

跨运行人民币预算需要同时显式提供两个参数；不提供时继续只执行原有请求数与 Token 限额。例如获准累计上限为 100 元时：

```powershell
node --env-file=.local/content.env scripts/generate-vocabulary.mjs --input .local/vocabulary-generation/run-01/queue.json --state .local/vocabulary-generation/run-01/state.json --limit 10 --concurrency 6 --max-requests 200 --max-tokens 300000 --max-cost-cny 100 --cost-ledger .local/vocabulary-generation/approved-20261203-cost.json
```

不同运行和返修任务使用同一个 `--cost-ledger` 才共享累计限额。账本已有更低上限时，较高的参数会被拒绝；可以保持或降低上限。账本使用独占锁，不同输出目录也不能并发占用同一账本；程序会等待已发出的请求结算后释放锁。该模式只允许生成和复核均为 `deepseek-flash`，不能套用到其他型号。

启用费用预算的状态会绑定规范化后的账本路径和批准上限。续跑仍须显式传入同一账本及不高于已批准值的限额；遗漏参数、换账本或删除账本后从零重建都会被拒绝。旧格式只有 `costEstimate` 的已计费状态也执行此约束，未启用过费用预算的旧状态保持原有行为。

锁文件一旦存在就拒绝进入，不自动按 PID 删除“陈旧锁”。进程异常退出后，先确认相关生成和复核进程均已退出，再人工核对账本、状态和锁内容，备份后只移除遗留锁文件：生成输出目录中的 `.generation.lock`、费用账本路径后的 `.lock`（以及复核工具自己的状态锁）。不要删除账本、状态或清零预留。重新使用原参数和 `--resume` 启动；遗留预留会保守转入未知费用。确认进程已退出之前不要移除锁，以免两个进程同时记账。

费用字段是 **estimated upper bound（估计上界），不是实际账单**。价格取自 [DeepSeek 官方价格表](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) 的 2026-12-03 核对值：未缓存输入 2 元/百万 Token、输出 8 元/百万 Token，忽略缓存折扣。请求前按消息 UTF-8 字节数加 1024 的输入上界、最大输出量预留；为覆盖响应或 usage 丢失，预留总量先按 8 元/百万计。收到完整 usage 后按输入 2 元、输出 8 元结算估计上界；只有总量或缺少 usage 时，未知量按 8 元计，完全未知时保留全部预留。进程中断留下的预留也会在下次打开账本时转为未知费用，防止重复使用额度。

日志及 `state.costEstimate` 提供累计估计费用、在途预留和剩余上界，真实费用以服务商账单为准。账本只累计启用该账本后的调用，不自动追溯此前未记入的运行；旧状态仍可恢复，请求数和 Token 限额照常执行。账本放在 `.local/`，不要重建空账本来绕过同一批准额度。

每批结果保存在 `content/drafts/`，保持 draft。生成、独立模型复核和代理审阅均不能标作人工审核。

## 本地审校

```powershell
node scripts/content-workbench.mjs serve --port 4317
```

用本机浏览器访问终端打印的地址。工作台只监听 127.0.0.1。选择批次，修改并保存 JSON，校验后查看每条填空、填入原形后的完整句、译文及选项。人工核对后填写审校人，记录通过或退回。

审核证据绑定词条内容哈希。正文、义项、例句、变体或版本变化会使旧审核失效。保存草稿、运行校验、模型无问题结论均不会自动发布。

已审批次可以通过 CLI 发布：

```powershell
node scripts/content-workbench.mjs publish <批次.json> --ids <词条ID列表>
```

发布要求当前内容的有效人工审核、完整结构与质量校验、干扰项释义可解析和整个批次无冲突。已有或历史词条 ID 不允许由该入口覆盖；不能通过重排旧义项或旧语境扩词。

## 课程与旧记录

已发布课程布局保持稳定，新增内容按核定范围接入。普通单元每 20 个义项，末单元可为 1 至 20 个，课程题量和完成条件跟随实际词数。旧 20 词单元的课程 ID、顺序和题量保持不变。

不同词书共享同一义项的能力记录，各自维护课程进度。同一拼写的不同义项不能直接互相视为学会。正式编排前需明确源条目与必需义项的映射，缺口、范围待确认或未审内容均阻止全量发行。

索引将词条分成较小的稳定分片，并提供独立的轻量检索文件。查词先查索引，打开详情时再加载语境；书内课程与旧学习记录仍先满足完整依赖。单词、短语、变体、义项分别统计，旧 `wordsPerBook` 发布字段保留兼容，新字段明确区分 lexemes / senses / phrases。

发布本次核心和选择题格式变更时，应一起更新 API 与前端，并验证旧事件、草稿、离线壳和跨设备同步；不能只上传新前端后继续使用不认识新选择标识的旧 API。

## 发布检查

```powershell
npm run validate:content
npm run validate:vocabulary
node scripts/check-shared-imports.mjs
npm test
npm run build
```

另运行 PostgreSQL 集成测试、严格范围覆盖、人工审核证据与课程编排门禁。验收包括完整范围可查可练、旧账号回放、短语和同形异义题、短尾单元完成、切书、词库更新及离线回退。只有全部必需内容达到发布条件后，才将对应词书标作完整版本。

当前制作状态（2026-12-03）：来源词表和参考资料已建档；正式课程仍为原有575个独立义项。首轮100词试产52条机器接受、48条返修。随后全量队列处理296词，154词进入草稿、142词未通过或遇接口错误、4525词尚未处理；接口返回HTTP 402余额不足后停止，状态、候选和失败原因已保存。新草稿含158个义项、474条语境。复测仍发现模型漏检，因此所有批次均保持draft，具体证据见 `content/quality/full-main-generation-20261203.json` 和审阅报告。机器接受数不能表述为已审核词数。

本轮断点保存在 `.local/vocabulary-generation/full-main-20261203/`。接口恢复后使用原状态和累计账本续跑；失败项需要显式重试，不能重建空状态来绕过记录：

```powershell
node --env-file=.local/content.env scripts/generate-vocabulary.mjs --input .local/vocabulary-generation/full-main-20261203/queue.json --state .local/vocabulary-generation/full-main-20261203/state.json --resume --retry-failed --limit 5000 --concurrency 12 --max-requests 30000 --max-tokens 100000000 --max-cost-cny 100 --cost-ledger .local/vocabulary-generation/approved-20261203-cost.json
```

续跑会跳过已保存的接受条目。队列中的241项词目/义项风险单独待编审，且正式发布仍需完成来源版本、义项映射及人工审核。服务器未部署本轮草稿。

新154词的逐项准备度检查中，152词因干扰项释义依赖等问题未通过工作台门禁；固定种子随机6词加高风险6词的抽查发现13条明确英文替代读法。这不是总体错误率估计，详见 `content/quality/draft-readiness-20261203.json` 和 `full-main-sample-20261203-agent-review.json`。首批15词已作编辑修订，保留原/新内容哈希，12词的认义选项已可解析，3词仍缺同词性的释义依赖；全部保持draft，见 `pilot-editorial-repairs-20261203.json`。发布前需要同时解决选项依赖和语句唯一性，不能只依赖模型无问题结论。
