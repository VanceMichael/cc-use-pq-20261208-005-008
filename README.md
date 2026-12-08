# 园际展品交接台

借展协调员、展厅和保管台用这套服务核对展品预约、在途责任、实际就位与撤展后的签收。公众导览只列出已获批准、已就位、展厅开放且没有未处理保管事件的展品。公众接口和工作人员操作使用不同的访问入口。

## 运行

需要 Node.js 22.16 或更新的 22.x。环境准备时按 package-lock.json 安装依赖。准备完成后运行 npm run build、npm test 和 npm run acceptance。验收使用本地临时数据库和环回端口，演示展品从接收入库、展示和撤展到复开数据库后重新确认在途任务。

运行 npm start -- --db desk.sqlite --actors /path/to/actors.json --port 8787。服务监听 127.0.0.1。工作人员名单由运营方独立保管，文件是含 id、role、token 的 JSON 数组。desk 身份另填 location，使用 room- 开头的展厅编号、staging 或 lender- 开头的出借方编号。角色为 planner、registrar、desk、editor、lead。每个身份使用独立的 24 到 128 字符随机令牌。仓库不附真实凭据。

## 接口

- GET /health 检查进程一般状态。
- GET /guide 查看当前公众导览，时间用毫秒表示，响应带 asOf。
- POST /desk/action/{operation} 执行签署操作，需 Bearer 工作凭据、JSON 对象和 Idempotency-Key。一个请求键对应提交人、动作和正文。重试同一已成功请求返回原结果及原序号；失效版本和业务拒绝返回带短码的错误。
- GET /desk/room/{id}?start=…&end=… 查询某时间段的峰值占用、预约与封闭记录。时间区间左闭右开，输入是 UTC ISO 时间。
- GET /desk/loan/{id} 查完整借展资料、当前责任、未完成交接及其关联材料。仅登记员和主管可读。
- GET /desk/queue/{location} 区分待发、待收与目前由该台负责的实物；现场台只看自己的区段。
- GET /desk/worklist?through=… 展开需要跟进的异常、到期归还、临时封场及未完成盘点。省略 through 时只查看当前需处理项。
- GET /desk/notice/{id} 查看已批准文本的当前可见原因。GET /desk/round/{id}、/desk/handover/{id} 查看本台盘点及交班。
- GET /desk/statement/{lender} 把归还后已结案、待复核和仍在流转的条目分开。
- GET /desk/tally 返回本地 UTC+08 营业日实时盘点。GET /desk/tally/{id} 查看已存班表。已存班表是签署时的独立记录。
- GET /desk/journal 支持 after、through、limit、actor、operation。分页请沿用第一页返回的 through，追加记录不会改变这一页组的范围。GET /desk/integrity 核对签署链条和最近状态的绑定。日志不会记下认证凭据。

## 借展与场地

登记员用 enroll-loan 创建合同，登记实物编号、联系人归属、可展示区间、归还时点以及所需空间和保管区位。出借方未出库前可撤销，已经流转的展品通过实物交接退还。correct-label 修改展示称呼和内部注意事项。借展编号以当前出借方为准。重复的在借实物编号会被拒绝。

规划员可用 register-room、reserve-space 为展品预约匹配的区位。规划时核对预约区间和并发占位，未移走的实物继续占实际面积。close-room 和 release-room 记录临时封闭和提前开放。原有占位及签收责任仍可核对。预约取消仅适用于尚未安装且未绑定待办交接的区位。

## 实物交接

issue-transfer 记录一件借展品的一段交接，输入目的 arrival、installation、removal 或 return，登记预计收件时间和封签。发件台用 dispatch-transfer 确认实际出发；只有目的地用 receive-transfer 复核封签后，保管责任才转给接收台。装入和撤下会改变展厅的实际占用。到场拒绝接收时，对适用的交接用 refuse-transfer、receive-back 办理返回原台。未收货前不能另安排一段冲突交接。

发现封签不一致、实物状态异常或盘点不符时，案件保留发件责任并阻止后续转运。open-case 可记现场发现，decide-case 由另一人解除或转主管。解除只恢复之后可做的操作，既有事实仍可回查。盘点用 start-round 冻结需观察的实物及原收件凭据，record-observation 区分看到、未找到和已依法移交，finish-round 封存结果。限时前有未完成项不能封存，超时后可留存未完成的记录。

## 对外说明、交班和结案

编辑用 draft-notice 准备观展提示，revise-notice 维护未批准稿件，由其他编辑或主管用 publish-notice 签署。后继内容可替换旧版，保管冻结、出库、未安装或封场会立即抑制显示。审批记录和原稿会留下。使用 retire-notice 下架已过时的说明。

换班人员可用 offer-handover、refresh-handover、answer-handover 或 cancel-handover 交接本台待办，交接图景改变后要重新确认。file-tally 保存主管签署时的当日班表。出借方已收妥或合同在出发前撤回后，用 prepare-return-review 汇总履历和最终交接凭据，由主管 decide-return-review 独立签署或退回。诸如封场、拒收、入库和退还各自具有独立的操作记录。

tests 目录提供可执行的本地测试与合成例子。
