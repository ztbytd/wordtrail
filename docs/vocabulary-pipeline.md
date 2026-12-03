# 词库制作与发布

本流程把来源范围、词典参考、未审草稿和已发布课程分开保存。生成任务不会修改课程，自动复核不会产生人工审校记录。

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

词典参考同时保留右列词族候选的父引用。`cet-word-families.json` 收录2520条候选关系，标记为待分类，不并入已审主词目覆盖分母。当前参考信息匹配8140条打印词形；另有12项缺词典匹配，见 `content/quality/reference-gaps.json`。能查到参考资料不代表已经有可练习课程。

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

当前制作状态（2026-12-03）：完整范围与词典参考已建档；正式课程仍为原有575个独立义项。首轮100词试产52条机器接受、48条返修，独立样本发现机器漏检，因此这些批次全部保留draft；审计证据见content/quality，不能将机器接受数表述为已审核词数。进一步模型调用等待预算确认，另有来源版本、义项和人工审校门禁。
