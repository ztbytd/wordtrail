# 词库制作与发布

本流程把来源范围、词典参考、未审草稿和已发布课程分开保存。生成任务不会修改课程，自动复核不会产生人工审校记录。

## 当前 OpenAI 生成流程

当前使用 `gpt-6.1-sol`，中等推理，每批最多5词。默认并发上限5；用户要求提速后，本轮显式试用10路，并观察实际吞吐和网关错误。本轮后续任务已按用户要求通过授权的 OpenAI 兼容网关续跑，密钥保存在被 Git 忽略的 `.local/content-xigong.env`；原官方配置单独保留。不修改 Codex 登录方式或订阅配置。旧逐词生成和长矩阵复核入口不用于本轮续跑。

2026-12-03用户明确要求继续全量，并授权“**不需要上限，没额度就停止，保留已经生成的内容**”。原美元账本已通过显式审批改为 `unlimited`，保留累计用量、费用及旧账本哈希，不重建归零。全量命令使用 `--full --no-cost-cap`；旧 US$0.10 试产限额仅为历史小样本设置，不再阻止本次生产。接口额度/鉴权错误会暂停任务并保存；普通内容错误进入后续返修，不再因单批质量问题停止处理所有剩余词条。

全量固定主输入位于 `.local/vocabulary-openai/full-20261203/primary-manifest.json`。主阶段4370词，每25词独立保存断点，内部每批5词、并发上限5；原始响应、规范化内容和复核结论分开保留。另有174项旧草稿待修、573项词形/义项/功能词编辑队列，以及独立的相关词候选；它们分别对账，不能只完成普通词队列就宣称全部完成。广东2027正式公共英语范围仍待可核验原文，2021高职课标3000行仍为准备基础范围。

新入口为 `scripts/generate-vocabulary-openai.mjs`。先准备明确单一常用义的输入，每词给出 `id`、`word`、`pos`、`meaning`、`hint` 和来源引用；词典的其他意思不会覆盖显式 `meaning`。可提供每词独立的 `candidateIds` 子池，所有候选必须为已发布且同词性的可解析义项。参考词典数据不会直接变成已审干扰项。

下面是早期试产命令的历史记录，不能用其中的US$0.10限额恢复本轮全量任务；本轮应使用原控制器、冻结输入和同一累计账本。

```powershell
node --env-file=.local/content.env scripts/generate-vocabulary-openai.mjs --input .local/vocabulary-openai/pilot-new-10.json --run-dir .local/vocabulary-openai/sol-new-run --ledger .local/vocabulary-openai/sol-cost-usd.json --mode generate --limit 5 --concurrency 5 --max-usd 0.10 --max-requests 8 --max-tokens 40000
```

每批只生成一次，先在本机检查结构、释义、候选依赖和重复内容，合格项再进行一次紧凑英文盲审。盲审隐藏答案、中文与原词条ID，每句返回全部可成立选项的短ID，只对异常给简短理由。缺选项、重复判断或多答案均阻止接受，不再逐选项输出长篇判定理由。失败保留原输出和问题，不自动重复生成；少量题目通过不能作为全量正确率依据。

主队列第33个分块起使用独立的 `vocabulary-quality-protocol.mjs` 适配器：生成要求两条英文线索，复核对原句的四个候选逐字替换并返回四个布尔值，程序再判断唯一性和目标匹配。`defect=none` 要求空理由，明确语言问题和拒评另列，避免把肯定说明当作语言错误。原v2协议和前32个分块保持不变，新旧状态使用不同协议指纹，归档器分别校验。

固定种子抽查原机器通过的10词30句，第一次代理审查标出7句风险；第二次独立裁定确认其中2句多解，其余5句依赖补词或额外叙事。新版格式对缓存30句的真实复核仍漏掉这2句，因此不能将格式约束视为语义正确保证。2词已保存独立修订提案，原稿保留。新生成首块的18词54句另作英文独立盲审，未发现多解、无解或目标不匹配，3句保留用语较正式的风格备注。该样本不能推断总体错误率，证据分别见 `content/quality/openai-full-blind-sample-20261203.json` 和 `openai-double-cue-sample-20261203.json`。

输出仅保存在运行目录的 `state.json`、`accepted.json`、`rejected.json` 中。`--mode repair` 需要输入原 `existingEntry` 和简短 `repairIssues`，只产生修复提案，保留原ID、类型、大小写规则、变体和版本，不覆盖原草稿。并发提交前再次对全部已接受内容检查重复；状态绑定输入、批次大小、协议、模型与价格。`--resume` 复用已存生成/复核响应，不能靠改批次大小重新收费；导出丢失时从状态恢复。

美元账本独立于旧 DeepSeek 人民币账本，使用微美元整数和每请求向上取整。以官方2026-12-03价格为依据，标准输入为2美元/百万Token、输出10美元/百万Token，预留与估算按含缓存写入上界的输入2.5美元计算，忽略缓存折扣，详见 [GPT-6.1 Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol)。费用字段为估算上界，不是实际账单。

早期验证的累计上限为US$0.10；本次全量已依据用户授权，在同一账本上改为无本地金额上限。所有并发仍共享请求数、Token和费用记录，缺usage、断线和崩溃预留保守计入。续跑不得换账本、修改价格或回滚已记录费用；现存锁需要先核实进程再恢复。HTTP400/401/402/429停止新增调用，保留所有已生成内容。无限额是取消本地金额门槛，不代表服务商额度无限。

首批 Sol 实测5词，生成和复核合计2次请求、5396个Token，累计费用估算上界US$0.03089。语言小样本逐句检查和教学干扰质量分别记录；原始结果全部复用同一三元组干扰项，已据此增加每词子池与重复三元组门禁。原始证据保留，未发布为正式课程。该小样本费用已计入全量共用账本。

第二轮只验证一个有独立子池的动词。两轮共4次请求、7500个Token，累计估算上界US$0.042758，无在途预留，随后停止付费调用。独立审查发现 `hire` 在免费器材租借语境也可能成立，模型紧凑复核未检出；该词按错误候选返修，不能把模型接受数等同于题目全部正确。内容编辑修订与机器原始输出分别留证，均未标人工批准。

六词已离线编辑修订，共18条语境，54次候选替换复核；严格校验为0错误、0警告。草稿位于 `content/drafts/openai-sol-pilot-20261203.json`，来源和调用快照见 `content/quality/openai-sol-generation-20261203.json`，原/新哈希与修订检查见 `openai-sol-editorial-repairs-20261203.json`。这些是小样本制作证据，正式课程仍为原有575个独立义项。

离线归档命令 `node scripts/export-vocabulary-production.mjs --job-dir .local/vocabulary-openai/full-20261203` 只读取已完成分块。它保存全部结构完整的生成草稿，并在 `content/quality/openai-full-primary-progress.json` 分别记录 `machine-accepted`、`needs-repair`、`review-incomplete`，绑定词条哈希和原始状态哈希。响应截断时只保留能够完整解析并校验的独立词条；未生成的ID单独列出。此操作不请求接口，不覆盖人工审校结论，也不改变原始状态中的机器通过数。

功能词使用独立的来源参考协议：候选必须有真实词性、明确中文释义和来源条目，不能伪造完整例句充当已发布词条。参考依赖尚未生成时保持 `requiresClosure`，后续要核对完整义项和干扰项闭包。冠词与限定词的兼容槽需要逐项显式声明，不把不同词性改写成同一词性来绕过检查。

### 授权网关续跑

用户在暂停后明确要求使用测试通过的 `https://us.xigong.cloud` 继续。本轮显式设置 `transportProfile: 'xigong-us'`，固定 HTTPS 端点并禁止重定向，仍使用同一模型；本轮并发已按用户要求从5路试调至10路。共享 session 与每个分块必须采用相同 profile；首次切换已有未完成状态时，必须提供独立原状态归档及字节 SHA-256。已完成分块直接跳过，旧内容指纹、价格记录和费用历史不重置。

原美元账本在网关阶段仅用于固定官网费率的参考估算，**不代表网关实际账单，也不保证是网关费用上界**。网关 profile 要求 `unlimited: true`，不以该参考值执行有限金额预算。网关 `/v1/usage` 提供的原生 USD 余额和 `actual_cost` 在私有目录独立记录；若同一 Key 或钱包有其他流量，前后差值只能称为账户观测增量。分组有效单价未核实时不推算实际费用。

新请求按生成、复核两个阶段分别记录 transport 来源；复用的旧响应不会被标成新网关产出。已保存生成内容只补必要复核，无保存响应的中断请求保留未知结果与保守费用记录，再进入明确补全队列。暂停回调在请求派发前复查，共享 session 的暂停不能被子任务放宽；在途响应仍可结算并保存。

请求 JSON 默认限60000个 UTF-8 字节。完整音标、变形与修订说明可能使合法返修批次略超该值；本轮完整任务显式使用 `requestBytesLimit: 128000`（CLI 为 `--request-bytes-limit 128000`），仅允许与 `full: true`、`unlimited: true` 同用。共享 session 和分块必须一致，预留仍按实际 UTF-8 字节计算；旧内容指纹、费用账本绑定与已保存回答保持有效。仅在长度校验发生于派发前、无阶段标记且无请求或回答证据时，才可归档原状态后显式恢复该失败记录；已派发但响应未知的记录不能按这种方式自动重发。

### 全量续跑与尾项整理

本轮私有主控制器使用 `withOpenaiVocabularySession`，多个分块共用一个全局批次槽池和同一费用账本。默认5槽；仅在 `full: true`、`unlimited: true` 下允许显式 `concurrency: 10`（CLI 为 `--full --no-cost-cap --concurrency 10`）。子任务可使用较低并发，不能超过共享上限。每个槽依次完成生成、检查和复核，再领取下一批；各分块分别保存状态。恢复前应核对控制器与状态锁，使用备份中的原控制器、冻结输入和原账本，不从示例新建任务重复购买已有内容。

`scripts/prepare-vocabulary-closeout.mjs` 只读整理主阶段的缺生成、仅复核、返修、待裁定和冲突队列。它复用已付费响应中可完整校验的词条，肯定说明或纯风格理由只能经逐行哈希绑定的离线裁定处理，不能批量抹除真实多解或语言错误。

`scripts/prepare-common-sense-queues.mjs` 使用独立冻结的111项常用义与词性修订输入，原75项和追加36项的证据分别保留。修订会重新核对对应词性的音标和真实变形；改变了词性时不沿用旧名词复数或旧动词读音。

词族分类另有2282个独立目标和6个经词典核实的补充目标。`scripts/prepare-family-queues.mjs` 在派发前刷新已发布词、草稿和现有队列的归属，完整内容才可复用，参考释义和排队记录不算已生成课程。`family-final` 需要显式停稳声明、各阶段摘要与完成日志的SHA证据，且所有协调锁、状态锁均已释放。词族引用始终保留 `sourceRole=family`，不增加官方主词目分母。

`scripts/prepare-secondary-closeout.mjs` 只读检查其他阶段，输出缺生成、补复核和返修队列。若一批因重复干扰项而整体解析失败，先逐条恢复合法词条，把实际重复的词单独返修；没有完整付费回答的词才进入补生成。参考协议沿用原目标、候选来源和复核清单，依赖完整性另行核对。

所有生成和归档控制器停稳后，使用 `scripts/merge-vocabulary-draft-revisions.mjs --manifest <明确变更清单>` 先做dry run。变更清单必须绑定当前词条哈希、提案哈希和目标文件；显式 `--apply` 也只合并草稿，不写人工审校或发布记录。合并后不能再用原主阶段归档器覆盖已修订草稿。

修订清单按明确常用义、冻结编辑提案和普通修订的顺序选择，后续版本必须有真实内容哈希链。目标中文标签增加了同义解释时，可显式传入 `--common-meaning-equivalences-file content/quality/common-meaning-equivalences-20261203.json`；该文件只对列出的10条接受内容核对首义，绑定原目标、实际接受状态及词条哈希。它不授予机器接受或人工审核，也不采用字符串包含规则放行其他义项。当前内容已完全符合常用义且有对应接受证据时，报告为 `already-current-common`，不创建空修订或重复调用。

常用义的首次修订因连接中断没有产出时，后续修订可通过原队列、清单、状态、批次指纹和当前目标逐项证明来源，继承该修订意图的优先级。输出仍按自身复核结果决定接受状态；普通词族元数据继续使用普通优先级。

整批输出因重复干扰项三元组失败时，完整原始词条可按原适配器和候选 bank 逐条重放。返修原稿 A 与恢复稿 C 的身份及原哈希一致时，清单保留未接受的 A→C 血缘边；后续已接受的 C→C 复核或 C→D 修订提供有效终点。恢复证明绑定原始对象、原文、状态、清单和输入指纹，保留原批次错误。缺少原始生成稿的 canonical 时，先用独立恢复证据准备 `expectedAbsent` 待审稿插入，再进入后续复核。

最后一组20词60句盲抽检记录在 `content/quality/openai-final-primary-blind-sample-20261203.json`：53句仅有预期常规读法，4句发现第二读法，3句使用带旧式或文学语域的义项。问题另做修订提案。抽检不能推断总体正确率，也不能替代完整内容与依赖检查。

以下 DeepSeek 运行记录与命令用于历史状态对账，不用于本轮 OpenAI 续跑。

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

## 历史 DeepSeek 生成队列

```powershell
node scripts/generate-vocabulary.mjs --queue-only --state .local/vocabulary-generation/run-01/state.json
```

队列去重三本书共用的词条，保留来源行、书别、义项提示和风险清单。已有已发布内容和其他草稿不重复生成。同形异义、多义选择、大小写歧义及来源拼写疑点需要单独复核，不能仅凭拼写相同判为完成。

历史接口配置仅放在本机 `.local/content.env`，使用 `WORDTRAIL_AI_URL`、`WORDTRAIL_AI_KEY`、`WORDTRAIL_AI_MODEL`、`WORDTRAIL_AI_REVIEW_MODEL`。下列历史命令的生成与独立复核均采用 deepseek-flash。勿将实际密钥写入文档、前端、队列清单或运行日志。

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

每批结果保存在 `content/drafts/`，保持 draft。生成和自动复核不会单独授予发布资格。内容审核与原人工审核使用不同证据类型，不能将模型接受结果登记为人工审核。

## 本地审校

```powershell
node scripts/content-workbench.mjs serve --port 4317
```

用本机浏览器访问终端打印的地址。工作台只监听 127.0.0.1。选择批次，修改并保存 JSON，校验后查看每条填空、填入原形后的完整句、译文及选项。核对后填写审核人，记录“通过”或“需修正”。原有人工审核入口和记录仍兼容。

审核证据绑定词条内容哈希。正文、义项、例句、变体或版本变化会使旧审核失效。保存草稿、运行校验、模型无问题结论均不会自动发布。

已审批次可以通过 CLI 发布：

```powershell
node scripts/content-workbench.mjs publish <批次.json> --ids <词条ID列表>
```

发布要求当前内容的有效审核、完整结构与质量校验、干扰项释义可解析和整个批次无冲突。已有或历史词条 ID 不允许由该入口覆盖；不能通过重排旧义项或旧语境扩词。

### 明确授权的内容审核

负责人可以明确授权使用内容审核结论发布。该路径不设置 `kind: "human"` 或 `humanReviewed: true`，也不自动转换旧模型接受结果。显示名称为“内容审核”，结论为“通过”或“需修正”。

先对本次完整发布批次生成检查快照：

```powershell
node scripts/content-workbench.mjs snapshot <草稿.json> [更多草稿.json] --output .local/review-checks.json
```

`createReviewStore().contentReviewSnapshot({files, ids})` 返回 `checksSnapshot`、`checksSnapshotHash` 和 `canApprove`。快照绑定完整词条哈希列表、当前词库及候选标签，记录结构、质量、别名、历史 ID、中文选项和真实内容依赖检查。新内容需要每义至少三条语境、三个不同干扰项；完整的既有已发布内容可以作为依赖终点，词典释义不能代替可练内容。完整批次只构建一次词库并运行各类检查。

负责人提供两份独立 JSON：

- 授权文件：`kind: "owner-content-review-authorization"`，包含 `authorizationId`、`owner`、实际授权原话 `userInstruction`、`authorizedAt`、`decision: "authorize-content-review-publication"`、`humanReviewed: false`、精确的 `entries: [{entryId, contentHash}]`，以及 `evidence: {file, sha256}`。路径均为项目相对 JSON 路径，哈希为文件原始字节 SHA256。最终授权及证据应保存到 `content/review-evidence/` 并随内容保留，保证干净检出后仍能复验；`.local/` 只用于临时检查。
- 内容审核证据：`kind: "content-review-evidence"`、`humanReviewed: false`，包含未经改写的 `checksSnapshot`、`checksSnapshotHash` 和逐项 `entries`。每项记录 `entryId`、`contentHash`、`reviewer`（可用“内容审核”）、`reviewedAt`、`notes`、`decision: "approved" | "needs-correction"`。`sections` 必须完整包含 `meaning`、`contexts`、`translations`、`distractors`、`metadata`、`sourceIdentity` 六项，每项提供 `status: "passed" | "needs-correction"` 和具体核对说明 `notes`；通过项要求六项均通过。

授权、证据和检查快照的词条范围必须完全一致。快照本身不是审核结论；证据中的说明应来自实际完成的内容审核。导入及发布命令为：

```powershell
node scripts/content-workbench.mjs import-review <草稿.json> [更多草稿.json] --authorization content/review-evidence/owner-authorization.json --evidence content/review-evidence/content-review-evidence.json
node scripts/content-workbench.mjs publish <草稿.json> [更多草稿.json]
```

导入只在 `content/reviews/` 写入当前哈希的 `kind: "content-review"`、`humanReviewed: false` 记录，不发布。发布时重新检查整个批次，并复验授权及证据的原始字节哈希；词条、候选标签、批次范围或来源文件发生变化时拒绝发布。原 `kind: "human"` 校验保持原义。

编排工具使用 `createPublicationReviewVerifier({root})` 缓存每份证据一次，再调用 `publicationReviewValid(entry, record, {verifier})`；写出前调用 `verifier.verifySources()` 检查读取期间的变化。该校验不能代替编排工具本身的结构、范围和历史课程门禁。

受信 CLI 证据和已发布批次限制为 64MiB、100万个 JSON 节点，发布写入也执行相同上限。浏览器编辑及单份草稿仍限制为 1MiB、1000条词条。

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

另运行 PostgreSQL 集成测试、严格范围覆盖、有效内容审核证据与课程编排门禁。验收包括完整范围可查可练、旧账号回放、短语和同形异义题、短尾单元完成、切书、词库更新及离线回退。只有全部必需内容达到发布条件后，才将对应词书标作完整版本。

当前制作状态（2026-12-03）：本轮枚举范围的全量草稿已生成，共7489条词条、7499个义项、22497条语境。5587个归一主词目和2288个独立/补充词族目标均有完整结构内容，143项明确的常用义纠正已满足。1192项修订合入草稿；包含已发布内容后，完整内容总计8064条词条、8074个义项、24147条语境。证据见 `content/quality/full-corpus-closeout-20261203.json`。

最终检查为751项测试通过、构建通过、内容校验通过。实际内容依赖图已闭合，未发现缺失依赖、无效词条或重复所有者；7479条草稿有可核对的选项释义来源，10条旧双义稿的20个义项完整保留，仍待补充标签来源核对。according、retarded另有用法待裁。所有新内容均为draft，尚需人工审校；本轮未部署，仓库中的正式课程仍为575个义项。

这里的生成覆盖不能替代正式考试范围确认：CET源文档声明词数5418，两种提取方法一致得到5377个可见主行，41行差额仍待核；154个编号源行对应75组词目，尚未完成全部源编号到义项的映射。广东2027专升本考试专项范围仍为pending，现有2021参考范围只作备考制作依据。Celcius、sobre等有疑点的印刷形式保留待核，不凭空补入正式词库。

本轮使用gpt-6.1-sol，显式全局并发上限10、每批最多5词，生成后另做独立模型复核；专用网关配置仅保存在本机忽略文件，费用账本继续累计。网关实际费用以其账户账单为准，旧官方价格估算只作参考，不能当网关账单或费用上界。当前所有生产任务已结束；后续如需续修，应从完整状态备份和对应提案建立新任务，不重新导出旧主批次覆盖已合入的修订。

## 2026-12-03 上线后的来源复核

以上生成收口记录保留当时状态。后续已完成内容审核并发布7489条新增词条，线上内容版本为`40a33982e5e1`：8064个词条、8074个义项、24147条例句。内容审核验证现有教学内容；它不代表官方范围或同形异义词的分列读法已经全部覆盖。

来源复核以当前已发布内容为对象，记录在`content/quality/official-vocabulary-scope-verification-20261203.json`及其四份分项报告中。

- CET官方PDF的129页词表经独立文本、全字体首列审计、Poppler栅格计数逐页核对，均为5377个可见主行，未发现旧提取漏行。前128页各42行，末页仅`zoom`一行；原文仍印总计5418。41恰等于末页未填词位置，但出版方的计数原因未取得正式说明，不能据此声称应用漏了41词，也不能代官方发布勘误。
- 源表只列词形，不提供释义、词性或读音。上标用于同形异音异义或同形异义词分列，不是每词的全部词典义项编号。75组共154个原行；按全部印刷拼法匹配到77个当前已发布义项。`check/cheque`与`story/storey`两组已覆盖最小印刷对照；`lead`、`minute`、`invalid`、`tear`、`wind`五组已确认缺少另一种现代读法；其余68组的额外分列语义仍需逐项确定。不能把154减77直接当作精确缺课数。
- 当前已教内容包括`lead`的“铅”，但缺“引导”；`minute`的“分钟”，但缺“微小的”；`wind`的“风”，但缺“缠绕、上发条”。因此按拼写匹配得到的主词目零缺失，不能用作完整词书的结论。
- 广东2027招生规定已经核验，具体公共英语范围须按当年《专业目录及考试要求》。尚未取得该册公共英语原章，不能确认2027沿用2021课标3000行，2027实际缺词数为未知。现有词书仅能确认覆盖已取得的2021课标主词表。
- 严格印刷拼法检查另列`Celcius`、`sobre`两种未确认为现代标准英语的印刷变体，不将其直接加入正确答案；`does`、`has`已分别作为`do`、`have`的变形展示，未设独立课程目标。

本轮仅核实来源与当前覆盖，未调用付费生成模型，未改动已发布词条、课程或线上服务。后续补充应从同形异义词核实清单建立明确目标，并在取得广东2027公共英语原章后重做考试范围对照。

## 2026-12-03 同形词补充与课程发布

按项目所有者“缺的内容就补齐”的要求，依据现有词表与现代常用读法直接补充课程。75组逐一处理：`check/cheque`、`story/storey`沿用已有教学，其余73组新增79个单义目标、237条语境。四级、六级各追加79个目标词义，广东词书追加66个；课程总数从5073增至5143，原单元、课程ID、成员顺序和已发布内容保持。

新内容使用独立ID，保留同一词形原有教学义。每条目标固定词义、词性、双IPA及真实词形，再生成三条语境并独立检查四个选项的原样替换。内容审核同时核对中文译文、词义和元数据；修订英文或候选池后追加独立复核。最终79条、237句、948次替换全部有当前哈希绑定的通过记录，见`content/quality/homograph-final-model-review-20261203.json`与三份内容审核报告及second补充报告。原始生成、超时请求、修订提案与费用账本均保留。

发布后统计：8143个词条、8153个目标词义、24384条语境、5143节课程。四级311单元/6201目标词义，六级390单元/7786目标词义，广东专升本158单元/3118目标词义。广东按2021课标词汇扩充，名称简化为“广东专升本英语”，主页面不再显示等待材料的提示。

异音词采用当前义项的例句辅助朗读，听辨题显示目标中文释义，减少孤立词头造成的读法歧义。普通词仍按单词朗读；题目ID和评分规则保持。Miss、Mount使用实际大写词头，来源词形到标题大写的调整逐条记录在课程映射中。
