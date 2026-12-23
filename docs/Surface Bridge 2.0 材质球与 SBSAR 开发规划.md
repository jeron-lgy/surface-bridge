# Surface Bridge 2.0 · 材质球预览与 SBSAR 编辑

基于 Windows 版 1.5.2 的开发提案。本文区分了本机已验证的能力和待开发的功能。版本号、界面和排期均为建议。

> 进度更新　2.0.0 开发版已接入 Adobe Integration Tools 3.1.0，可独立于 Designer 生成贴图。Eagle 实测与配置步骤见[当前开发版说明](releases/v2.0.0-dev.md)。下文保留原始方案供对照。

## 一次完整的使用过程

在 Eagle 里选中一块木地板，打开 Surface Bridge。先转动材质球，看木纹在高光下是否清楚，再滚轮放大检查接缝。如果选的是 SBSAR，切到亮面预设，调低粗糙度，看看效果。满意后选 2K，发送到当前 C4D 工程。切到 Blender，再发同一版，直接复用生成的贴图。接着调整色调，另发一版做对比，上一版的贴图和模型外观保持原样。

这个流程需要两项独立能力。**材质球负责看，SBSAR 模块负责生成贴图。** 普通 PBR 目录和 SBSAR 共用材质球、通道处理和发送流程。没打开宿主也能选材、查看和调参。

| 用户动作 | 预期结果 |
| --- | --- |
| 选普通 PBR 文件夹 | 保留当前一键发送。选材面板选中一套时增加「预览材质球」，设置中可改为默认先预览。 |
| 直接选一个 SBSAR 文件 | 打开编辑页，先按文件默认值出第一张预览。多个 Graph 先选一个。 |
| 同目录有预烘焙贴图、封面和一个或多个 SBSAR | 先列出「现有贴图」和每个 SBSAR，可明确选择。直接点选的 SBSAR 优先。封面不参与通道匹配。 |
| 拖动或缩放 | 立即改变观察角度或距离。固定灯光，便于看反射。视角、缩放不会改变贴图、UV 或发送内容。 |
| 修改参数 | 保留上一帧并显示「正在更新」。新贴图整套就绪后替换，保留视角。可恢复单项或全部默认值。 |
| 点击发送 | 明示工程、渲染器、尺寸和跳过的通道。生成最终贴图，再由现有接收端创建可编辑的节点材质。 |

首版把参数编辑放在 Eagle。C4D 的 Octane、Redshift 和 Blender 的 Cycles、EEVEE 收到的是已生成的 PBR 贴图与节点。需要继续改程序化参数时，回 Eagle 调整再发。宿主内直接编辑 SBSAR、拖动参数同步修改场景、批量烘焙和编辑 SBS 源图均留待后续评估。

## 编辑页

建议沿用现有插件窗口。宽窗口用左右两栏，窄窗口按「预览 / 参数 / 通道」切换，底部保留发送操作。现有默认窗口为 680 × 420，需同时验收最小尺寸 360 × 230。普通贴图隐藏参数区。

| 区域 | 内容与行为 |
| --- | --- |
| 顶栏 | 返回、材质名、来源类型。多 Graph 才显示切换。切换时隔离每个 Graph 的参数。 |
| 左侧材质球 | 默认中性棚拍环境，左键拖动旋转、滚轮缩放、双击或按钮复位。标注预览分辨率和刷新状态。 |
| 右侧编辑区 | 预设、常用参数、搜索、已修改、全部参数。通道页显示缩略图、映射关系、法线方向和未使用原因。 |
| 底栏 | 目标工程与引擎、输出分辨率、发送按钮。无工程时提示连接，预览可继续。出图时可取消，提交宿主后沿用现有回执。 |

**本地预览和连续试材分开。** 看材质球不会创建宿主材质、读取物体作为预览目标或启动试材租约。现有「连续试材」仍用于在真实模型上比较。首版不把 SBSAR 加入自动轮播，避免一次选材触发多套烘焙。

## 本机可行性验证

使用本机 Designer 目录的 `sbsrender.exe` 15.0.1 和 Illustrator 附带的 `ash_wood_parquet_english.sbsar`，在独立临时目录实测。结果只代表该设备、该文件和本次调用，不作为所有材质的速度承诺。

| 测试 | 观察 | 对开发的影响 |
| --- | --- | --- |
| 读取信息 | 1 个 Graph，51 项输入（含系统项），9 项输出，3 个预设 | 先给预设和常用项，完整列表支持搜索。 |
| 512² 全部 9 张 PNG | 两次约 1.18 秒和 1.04 秒 | 参数停手后合并刷新，旋转缩放完全在本地完成。 |
| 512² 仅基础色、金属度、粗糙度、法线 | 约 0.78 秒 | 优先请求需要的输出，视材质增加 AO、透明度等。 |
| 2048² 全部 9 张 PNG | 约 10.07 秒 | 点击发送后再生成高分图，显示阶段和耗时，按参数复用结果。 |
| `wood_roughness` 从 0.25 改到 0.85 | 同尺寸下粗糙度图哈希变化，基础色哈希相同。选用 Plain Cut Glossy 预设后两种覆盖值也产生不同的粗糙度图 | 可以用「预设 + 用户覆盖项」表示一次编辑。 |
| 将 9 张图交给当前 `TextureMaps` | `basecolor` 和 `diffuse` 同时匹配基础色，出现冲突 | 先按 SBSAR 输出用途和工作流筛选，再走已有通道逻辑。 |

**已知限制**　本机 `info` 输出包含参数标识和数值类型，没有给出完整默认值、范围、枚举标签或控件语义。该样本的 `FLOAT3` 可能表示颜色，其他文件里也可能是向量。不能仅凭类型生成颜色选择器，也不能把所有整数做成开关。尚未验证 Eagle 内 WebGL、真实素材库选取、宿主导入和工程重开。

**参数元数据补充**　[Adobe 的 SBSAR 格式说明](https://experienceleague.adobe.com/en/docs/substance-3d-designer/using/learning-tutorials/essentials/glossary)指出可以读取归档中的 XML。对上述木地板样本只读检查后，确认 `wood_roughness` 是默认值 0.5、范围 0 至 1、步长 0.01 的滑杆，`wood_color` 是颜色控件，`cut` 有四个选项。这个结果只适用于带有相应描述的文件。读取描述可以建立参数面板，修改参数后的贴图仍需引擎计算。实现时限制解压大小，禁用外部实体与外部 DTD 加载。

## Materials SDK 获取与公开发布

**决策**　正式版以没有 Designer 的 Windows 电脑为目标，优先评估官方 Materials SDK。开发期继续使用现有的本机命令行引擎。独立运行在技术上可行，公开免费内置的权利尚未确认。按用户安排，另一台电脑的验证放在大版本完成后。

### 获取与运行

1. 打开 [Adobe 官方 SDK 页面](https://developer.adobe.com/substance3d-sdk/)，点击 Materials SDK 下的 Download，进入 [Adobe Developer Console](https://developer.adobe.com/console/servicesandapis)，按提示登录 Adobe ID。
2. 搜索 `Adobe Substance 3D Materials SDK`，选择支持 Windows x64 的正式发布版本。下载时记录版本、适用条款、可分发组件清单和第三方声明。具体包名和授权以登录后实际可见内容为准。[Adobe 官方集成示例](https://github.com/adobe/USD-Fileformat-plugins/blob/main/README.md)列出了同一获取流程。
3. 在 Eagle 一侧用独立的本地程序封装 SDK，读取参数并调用引擎生成像素。预览尺寸的结果交给材质球，正式尺寸的结果由图片编码器写为 PNG 等格式。C4D 与 Blender 只接收标准贴图和材质信息。SDK 的编译工具与示例不需要发给用户。

[Adobe 的 USD 示例](https://github.com/adobe/USD-Fileformat-plugins/blob/main/sbsar/README.md)使用 Substance Engine 按参数生成纹理。[官方 Blender 安装说明](https://experienceleague.adobe.com/en/docs/substance-3d/ecosystem/3d-applications/blender/downloading-and-installing-the-plugin)列出插件和 Integration Tools 两项依赖，未列出 Designer。这些案例支持独立集成的技术判断。Blender 的运行工具是否可以供其他插件调用或打包需另行确认。

### 分发边界

核对了 [Adobe 开发者使用条款](https://www.adobe.com/go/developer-terms)（公开链接指向 2024 年 6 月 18 日版）。未取得登录后的 SDK 包与专用许可，以下为发布前的核对依据。

| 事项 | 对 Surface Bridge 的影响 |
| --- | --- |
| 第 4.1、5.1、5.2 条 | 一般条款允许开发测试，随获准软件分发目标代码受 Adobe 审批及渠道条件约束。需确认 GitHub Releases 与 Eagle 插件市场分别是否适用。 |
| 第 4.5、6.6、6.8 条 | 核对第三方声明、开源许可和转授权限制。本项目 Blender 接收端使用 GPL-3.0-or-later，避免将 Adobe 代码链接进该扩展。进程分离后仍需核对随包分发条件。 |
| 第 7.1 条 | Adobe 保留收费权。公开资料未确认本项目应收费，也未明确保证免费、免版税或终端用户无需登录。 |

未确认前不将 Designer 安装目录的 EXE、DLL 或第三方集成工具放进安装包。若获准分发，仅打包允许的运行组件和必要声明。否则保留本机引擎选项和普通 PBR 预览。此前按 Designer 文件测算的体积不能作为 SDK 包大小。

### 可向 Adobe 确认的问题

官方合作联系邮箱为 `substance-3d-partnership@adobe.com`。以下为未发送的询问草稿。

> **Subject — Materials SDK runtime distribution for a free Windows plugin**
>
> We are developing Surface Bridge, a free Windows plugin for the Eagle asset manager. A local helper would use the Substance 3D Materials SDK to render users’ own SBSAR materials for interactive preview and texture export. The Cinema 4D and GPL-licensed Blender receivers would only consume image files and material metadata.
>
> May we bundle the compiled helper and required runtime components in our plugin on GitHub Releases and the Eagle plugin marketplace without fees or royalties? Which binaries and notices are permitted or required? Do we need approval for these channels or for each update? Can end users render locally and offline without Designer, an Adobe ID or a subscription? Are there any conditions on shipping the separate Blender receiver in the same installer?

## 共用模块怎么拆

当前 `eagle/plugin.js` 的 `runImport → openFolder → send` 将选目录、识别和发送串在一起。第一步从 `openFolder` 抽出「准备材质」，让准备完成后可分别进入快速发送、材质球或编辑器。保留 `matching.js`、`sender.js` 现有入口和原始贴图发送的行为。

```text
Eagle 文件或文件夹
  ├─ 普通贴图 → 文件名识别、尺寸选择 ──────────────────┐
  └─ SBSAR → 读 Graph 与参数 → 生成选定尺寸的贴图 ───┤
                                                     ↓
                               通道清单、转换规则、来源和版本
                                  ├─ 本地材质球（无需宿主）
                                  └─ 目标能力检查 → 现有发送与回执
                                                      ├─ C4D
                                                      └─ Blender
```

下表文件名为建议，优先沿用现有独立 JS 模块和 Node 测试方式。

| 模块 | 责任 | 隔离边界 |
| --- | --- | --- |
| `selection.js` | 从 `plugin.js` 抽选中项、目录解析和混合来源选择。用 [Eagle 的选中文件接口](https://developer.eagle.cool/plugin-api/api/item) 读文件，保留 `grid.js` 读取目录卡片与手选回退 | 只有选中项确认为 SBSAR 才走文件分支，检测切库和选择过期。 |
| `material-plan.js` | 统一来源、通道候选、分辨率、操作、冲突、跳过原因。沿用 `TextureMaps.build` 的通道转换 | 保留全部候选，预览和目标工程分别按能力生成最终清单，避免宿主离线时无法预览。 |
| `material-viewer.js` | 接受通道清单，加载和替换纹理，处理旋转、缩放、复位、尺寸变化及资源释放 | 建议本地打包 Three.js 与控件。组件只消费贴图，不调用 Eagle、烘焙器或宿主。 |
| `sbsar.js` | 探测引擎、读取 Graph / 输入 / 输出 / 预设，按指定参数渲染，返回真实文件和用途 | 封装命令行差异。将来更换支持丰富元数据的引擎时，界面和发送模块保持不变。 |
| `material-editor.js` | 管理当前 Graph、预设、覆盖值、刷新队列和发送快照 | 界面状态不写回原文件。关闭时取消预览任务，销毁查看器。 |
| `material-outputs.js` | 管理临时预览、正式贴图、参数记录、校验与复用 | 正式贴图和临时缓存分目录。清理预览不会破坏已发送工程。 |
| `sender.js` 与两端 Python | 保留工程发现、能力协商、材质创建、自动赋材、确认和回执。扩展来源识别和定位 | 两端不各自实现 SBSAR 解析与生成。 |

模块之间传递两类对象。编辑记录保存源文件版本、Graph、预设、用户明确修改的参数和随机种子。贴图清单保存该次生成的用途、路径、颜色空间、转换、实际尺寸、警告和对应的编辑版本。查看器仅接收贴图清单，发送端只接受已完成的正式结果。

## 两项功能的实现细节

### 1. 可复用材质球

- 基础色按颜色空间读取，粗糙度、金属度、法线和 AO 按数据读取。复用现有 ORM 拆分、Gloss 反相、DX 法线翻绿和 AO 规则，确保每个转换只应用一次。用已知方向的凸纹图验证法线。
- 第一轮先把 PNG、JPEG 和 SBSAR 生成的 PNG 做通。逐项验证 TIFF、TGA、BMP、EXR 的解码与色彩处理。无法预览的通道单独提示，保留原图发送。高度先用凹凸近似，明确标识，C4D 置换仍受现有开关控制。
- 旋转只动球体，缩放只改相机距离。纹理更新时保留相机和灯光。仅交互或画面变化时绘制，按需缩小大图，销毁旧纹理、材质、监听和 GPU 资源。WebGL 不可用时退回贴图缩略图。
- 预览用于判断纹理、反射和方向。对环境光、色彩管理和置换敏感的材质仍以目标工程渲染为准。

### 2. SBSAR 参数和出图

1. **检测环境。** 优先使用用户指定的引擎，其次使用获准随包分发的 SDK 运行组件，最后检查本机 Designer 安装目录和 PATH，记录版本并试读。开发版先接本机引擎。缺失时关闭 SBSAR 动态预览和出图，显示配置入口。普通材质仍可用。
2. **按真实信息生成控件。** 优先显示预设、随机种子及已验证语义的颜色、粗糙度等常用参数。未确认范围的标量用数字框，向量按分量填写，已知范围才用滑杆，有枚举信息才用下拉框。未改值显示「使用材质默认值」，重置时移除覆盖。缺少必需外部图像输入时说明原因，首版不做外部图片编辑。
3. **控制刷新。** 预览默认 512²，停止操作约 300 毫秒后合并提交。只允许一个活动预览和一个最新待办。结果按素材、Graph 和编辑版本校验，迟到的结果直接丢弃。生成失败保留上一帧并标记过期，禁止把旧帧当本次结果发送。
4. **规范输出。** 先用 Graph 的输出用途，缺失时再按名称匹配。金属度工作流优先 baseColor、roughness，缺少时再评估 diffuse、反相 glossiness。不要自动混入另一套工作流的 specular。高度对应现有 displacement，法线方向不明时允许手选。同用途存在多个等价候选才进入人工确认。
5. **生成最终版。** 默认 2K，可选 1K、2K、4K，按实际输出检查尺寸。点击时锁定编辑记录、通道选择、目标工程和赋材目标，出图完成再复核。参数变动需重新确认，目标工程变化时停止发送。预览文件绝不代替正式图。
6. **隔离任务。** 使用参数数组启动本机程序，限制并发、耗时和输出目录。实测日志可能混入标准输出，需分离并校验结果清单。逐项确认文件存在、可读、位于独立任务目录内。失败或取消不发布半套文件，不提交宿主操作。

## 保存、复用和旧工程兼容

目前两端以 `library + folder` 匹配来源，`sender.identify` 和 `resources.js` 把贴图关联到 Eagle 图片条目。同目录两份 SBSAR 会被当作同源，生成的 PNG 也没有自己的 Eagle 图片 ID。此处必须单独改造。

- **区分来源与版本。** 普通 PBR 保持旧规则。SBSAR 来源用素材库标识、文件条目 ID、Graph 标识。文件内容指纹、引擎版本、预设、规范化参数、种子、尺寸及输出配置决定生成版本。目录仅用于导航，支持未归档到任何文件夹的条目。
- **稳定保存。** 在用户可配置的持久目录按版本存储贴图和参数清单，默认放在本机 Surface Bridge 数据目录下。临时目录通过校验后再发布。相同版本可跨宿主复用。再次发送改过的参数默认新建版本，明确选择「更新已有」才替换引用，并保留现有的手改检查和撤销。
- **找回与归档。** 两端的记录校验、同源匹配、活动来源、Eagle 定位以及资源检查均识别新类型。定位回原 SBSAR 条目，归档复制真正的贴图。缺图时优先找正式副本或工程归档，需要重烘时核对源版本与配方。原文件已改动则提示另存版本。生成图不能误用 SBSAR 文件本身修复。
- **旧接收端。** 新增来源能力标记。旧版仍可按现有流程接收普通 PBR。SBSAR 只提供明确提示后的静态贴图副本，关闭来源复用、更新和定位。支持完整追踪需升级接收端。

## 开发顺序和验收

| 阶段 | 可交付成果 | 通过条件 |
| --- | --- | --- |
| 0 · 环境验证 | Eagle 内读取单个 SBSAR、启动本机引擎、显示 WebGL 球体的最小验证 | 在真实 Eagle 中验证选中文件和文件夹切换、首帧、中文路径、无引擎与无 WebGL 降级。命令行单独验证已完成。 |
| 1 · 共用模块 | 拆出来源选择和通道清单，接回旧发送流程 | 同一批普通素材改造前后 maps、options、冲突和跳过原因相同。一键发送、连续试材、归档和回执回归通过。 |
| 2 · 材质球 | 普通 PBR 可离线预览，选材面板可进入 | 无宿主时也能旋转、缩放、复位。连续切换 20 套无旧图闪回或持续显存增长。交互不启动烘焙。 |
| 3 · SBSAR 编辑 | 选 Graph、换预设、调参、重置、低清刷新与正式出图 | 用木地板、金属、多 Graph 和非标准输出样本测试。快速连续修改 10 次只显示最后一次。取消、超时和切库不串图。 |
| 4 · 发送与来源 | 支持双宿主、持久版本、定位与归档 | 同文件两组参数互不覆盖。同目录两份 SBSAR 不串材质。两端重开工程、清预览缓存仍正常。旧接收端降级可见。 |
| 5 · 发布验证 | 中英文界面、离线依赖、安装包和升级包 | 四种渲染器分别与手工接图对照。验证赋材、撤销、复用、归档及旧版升级。同步包内接收端并检查依赖许可。 |

测试沿用 `node --test tests/*.test.js`、`python tools/check_package.py` 和现有宿主冒烟测试。新增模块和本地前端依赖需同步更新打包白名单、子目录文案检查及两套语言文件。自动测试使用自制的参数清单和贴图，开发机样本和生成贴图不随包分发。

**第一个可试用版本**　先交付普通 PBR 的独立材质球和一键发送回归，再接入一份真实 SBSAR，跑通「改粗糙度 → 看材质球 → 发送 2K → 关闭插件重开工程」。这条流程通过后再扩充参数控件、格式覆盖和更多预览模型。
