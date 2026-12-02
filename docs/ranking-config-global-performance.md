# 排名配置全局性能优化：小程序验收记录

## 范围与基线

- Feature：`ranking-config-global-perf`。
- 工作分支：`agent/ranking-config-global-perf`。
- 开发目录：`features/ranking-config-global-perf/miniapp`。
- 本仓初始基线为 `origin/master` 的 `fb71264`，其中没有排名页。实施前已向用户说明，并以保留历史的方式合并 `origin/agent/academic-major-ranking`，本地合并提交为 `e7bedca`；没有修改原排名分支。
- 本文记录本次小程序优化与本地验证，不代表已发布、已部署或线上延迟达标。

## 契约来源与部署依赖

生成客户端的唯一输入是同一 Feature 后端的 `../backend/api/openapi.yaml`，源定义由后端 `schemas/academic_ranking.yaml` 生成。后端契约与实现提交为 `0b38c8ef483407213e4b11450f1b16d8b42a2203`，客户端生成结果已经与该版本的 OpenAPI 核对一致。公共 API 契约见 [campus-academic-api PR #10](https://github.com/LDouble/campus-academic-api/pull/10)。各仓 PR 合并和部署仍分别验收，不以本地提交冒充已部署服务。

客户端已通过生成器更新，没有手工修补 `src/api/generated/schema.ts`。

本次使用兼容扩展字段：

| 接口 | 字段与用途 |
| --- | --- |
| `GET /rankings/options` 请求 | `auto_latest` 用于无已选统计期时由服务端定位最新本人学期；`include_courses=true` 请求完整可见课程清单 |
| `GET /rankings/options` 响应 | `resolved_period` 确定实际统计期；`visible_courses` 与本响应的版本和统计范围一起核对草稿 |
| `PUT /rankings/actual-major` 响应 | 复用返回 `selection.target_label` 和 `revision`，不再保存后重复读取本人选择 |

已完整选择的统计期保持用户选择；尚未完成的统计期继续显示选择元数据。完整范围下，缺少课程数组或自动发现时缺少实际统计期会明确提示错误，避免误把缺失契约当成空数据而删除用户课程规则。空课程列表应由服务端返回 `[]`。

上线顺序必须先完成公共契约、Academic 与后端服务升级及验证，再发布小程序。旧服务不会提供完整新响应，本客户端会明确报错，不能用旧服务验证新交互成功。

## 已实现行为与验收依据

| 用户行为 | 实现结果 | 自动验证 |
| --- | --- | --- |
| 首次进入排名 | 本地凭据与草稿读取后，`profile`、单次 `options`、本科 `actualMajor` 同时开始；身份核对前不发布选项 | 延迟 `profile` 回包，断言另外两路已经开始，页面尚未发布排名选项 |
| 恢复草稿 | 直接使用同一 `options` 响应的实际统计期与完整课程清单核对，不再重复 `options` 或循环调用 `courses` | 单次请求计数、跨视图保护、缺失清单及统计期保护、原草稿不被修改 |
| 打开实际专业 | 同一点击事件立即切到专业面板；未命中缓存时展示骨架，复用本人选择 | 延迟候选回包时确认面板已出现；打开面板不重复请求 `actualMajor` |
| 专业候选预热 | 首屏稳定约 300ms 后静默预热，按教务身份缓存并合并并发读取；显式重新加载会失效缓存 | 定时预热计数、重复打开零新增读取、旧身份清屏 |
| 切换统计期或人群 | 保留旧内容并显示局部刷新状态；不重复查询已验证 `profile` | 延迟新范围回包时页面仍存在，学籍请求计数不增加 |
| 连续确认统计期 | 150ms 防抖，只发送最后一次范围读取，使用序号拒绝旧响应 | 连续两次确认重置计时，最终只增加一次范围请求并保留最后统计期 |
| 保存实际专业 | 根据保存响应更新当前选择并立即返回主面板，在实际专业范围下仅刷新一次选项 | 生命周期测试覆盖真实乐观锁版本、失败后的最新选择与重试 |
| 打开单课排除 | 同一事件直接过滤内存 `visible_courses`，本地搜索，不请求 `courses` | 将 `courses` 网络调用设为失败断言，面板仍立即显示课程 |
| 回到前台 | 保留内容，静默核对身份与刷新范围，不显示全局忙碌状态 | `useDidShow` 页面事件与身份变化边界测试 |

## 独立影响审查后的回归保护

独立审查发现并复现了两项中间实现中的状态问题，均已修复，并保留真实页面事件回归：

1. 计分修改可能取消 150ms 防抖或静默身份核对，导致新统计期规则混入旧选项与旧确认。现在范围尚未就绪时局部禁用计分编辑，事件入口也拒绝该修改；统计期确认独立允许继续更新防抖。`invalidate` 不再自行恢复范围就绪状态。身份核对使用独立的页面存活、会话代次、用户、凭据版本和身份令牌作用域，不因本地请求序号变化而取消。
2. `actualMajor` 首次失败后，由于 `profile` 已成功而不再重试，可能展示错误默认选择并使用错误的 revision。现在本人选择有独立加载状态，失败后下一次范围加载会并行补读，且不重复读取学籍。

独立审查已再次运行这两个事件序列以及新增性能交互冒烟，结果通过。原有计算、身份换绑、会话失效、草稿写入失败、课程确认、编辑快照、学籍任务幂等和结果保留边界继续通过。

本次性能修改没有进一步改动 `draft.ts`、`confirmation.ts`、`class-tree.ts` 或凭据存储逻辑；这些行为由既有测试与新增事件测试共同核对。

## 最终本地验证

以下结果对应最终 TypeScript 与样式代码，验证日期为 2026-12-02：

| 命令 | 实测结果 |
| --- | --- |
| `node_modules/.bin/eslint src --ext .ts,.tsx --max-warnings 0` | 通过，全量源码零 lint 错误、零警告 |
| `node_modules/.bin/tsc --noEmit` | 通过 |
| `npm run test:academic-ranking-draft` | 通过，包含草稿、生命周期、状态边界和新增性能交互四组脚本 |
| `npm run build:weapp` | 通过，最终 Webpack 构建 41.48s；分包资源归位与主包体积守卫通过 |
| `node_modules/.bin/openapi-typescript ../backend/api/openapi.yaml -o /tmp/ranking-config-global-perf-schema-check.ts` 后执行 `cmp src/api/generated/schema.ts /tmp/ranking-config-global-perf-schema-check.ts` | 通过，生成客户端与后端当前源契约一致 |
| `git diff --check` | 通过 |

最终构建主包原始体积为 **2,068,530 / 2,097,152 bytes**。构建仍输出既有 Sass 颜色插值及 Webpack `common.js` 推荐体积警告，没有把这些警告记为已修复。

初次构建在沙箱内触发 macOS `system-configuration` 的 `NULL object` panic，已停止该进程；在经授权的本机环境重新构建后通过。没有通过改变业务配置绕过检查。

依赖复用自原排名 Feature 的 `node_modules`；已核对锁文件、依赖声明与包管理器一致，只建立本机忽略的软链接，没有安装或升级共享依赖。

## 模拟器视觉证据与未覆盖范围

- 使用当前 Feature 的 `project.config.json`，AppID 为 `wx0d9936d6708f44c0`。
- 微信开发者工具检查：技能版本 `0.3.10`，`versionRelation=equal`，开发者工具已登录，CLI 不要求令牌。
- 最终构建后刷新指定 Feature 模拟器，并打开 `pages/academic/ranking/index`。随后 `automation_runtime_info` 确认实际页面路径正确，没有把“触发刷新成功”当成页面已成功加载。
- 当前小程序运行时没有有效的平台与教务身份，实际展示“请从成绩页重新进入”的会话隔离态。已目视核对该画面，未发现横向溢出或微信胶囊遮挡。
- 本地截图证据：`/tmp/ranking-config-global-perf-simulator.jpg`，586 × 1266。该临时图片未纳入版本管理。

**仍需补充的真实环境验收**：使用有效测试身份，在已升级的新 Academic 与后端服务上验证专业面板骨架、候选预热、单课面板、统计期切换与前后台恢复；补充 320 / 360 / 375px 和深色模式的实际画面核对。本次脚本已覆盖这些交互的页面事件与状态边界，但不替代已登录模拟器或真机全流程、真实服务延迟及完整视觉验收。

本仓没有测得真实 HTTP 的 P50/P95/P99，也没有把内存事件测试的“立即切屏/零请求”解释为生产网络延迟达标。3 万学生 / 500 班配置 RPC Benchmark、真实 MySQL/Redis 一致性和上线后 24 小时日志验收由 Academic、后端和整体联调报告提供。
