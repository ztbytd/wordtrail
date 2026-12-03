# 词书扩充

`scripts/compile-vocabulary-release.mjs` 默认只生成预览；内容审核和内容发布由工作台执行。课程编排只修改 `content/books.json`，不发布词条。

来源对应关系：

| 来源范围 | 词书 ID | 说明 |
| --- | --- | --- |
| `cet4-2016` | `cet4` | 四级主词目及有来源的词族 |
| `cet6-full-2016` | `cet6` | 包含四级基础范围；跨词书重复合法 |
| `hvet-english-2021` | `gd-upgrade` | 2021高职英语课标基准；2027考试范围待核 |

编排保留旧单元对象、成员次序和课程 ID。新增义项按来源顺序分组，每单元最多20项；若某目标是同单元另一目标的干扰项，延后至下一单元。无法凑满的中间单元和旧短尾单元登记为 `sealedPartialUnits`。词书新增成员不代表已核完来源的全部义项编号。

先保留原575条已发布内容的快照，再完成新内容审核和发布。准备操作会同时写入成员映射和当时已发布快照；发布后重新准备映射时，应继续使用发布前保留的原快照作历史边界。

```powershell
node scripts/compile-vocabulary-release.mjs --prepare .local/course-before-publish --provenance .local/vocabulary-openai/family-production-targets.json --provenance .local/vocabulary-openai/family-hold-reviewed-targets.json
```

内容完成审核并发布后，以当前内容重新准备成员哈希，再预览：

```powershell
node scripts/compile-vocabulary-release.mjs --prepare .local/course-after-publish --provenance .local/vocabulary-openai/family-production-targets.json --provenance .local/vocabulary-openai/family-hold-reviewed-targets.json
node scripts/compile-vocabulary-release.mjs --membership .local/course-after-publish/memberships.json --baseline .local/course-before-publish/baseline-published.json --preview .local/course-final-preview
```

预览通过后，显式追加 `--apply` 才原子更新课程。新内容须已发布并具有绑定当前内容的 `publicationReviewValid` 证据；只有原已发布快照中哈希相同的条目免于重复审核。原草稿可继续保留；同ID的已发布副本与草稿必须内容哈希相同，否则准备操作拒绝。

纯函数接口：`buildSourceMemberships({entries,scopes,provenanceItems,rowMappings})`、`planVocabularyRelease({...})`。CLI文件加载会一次创建发布审核verifier，并在提交前复核来源字节。

大书达到1000个目标义项后使用按稳定单元块组织的详情分片，每块通常最多200项。首页加载当前词书首块和实际学习记录、保存练习所需分片；开始课程、摸底和复习前补齐所需词义。中文选项和未下载单元的词汇检索只用轻量标签。旧索引与旧详情缓存仍受离线更新事务保护，新分片503时保留旧版本。
