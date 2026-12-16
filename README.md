# TRENCHLINE

**OPERATION IRONVEIL · VELA PASS · 26 OCT 1944**  
一个用代码生成的、浏览器里直接可玩的二战电影感第一人称射击原型。

> 视觉基调来自 UI 概念图 [docs/reference/02-trenchline.png](docs/reference/02-trenchline.png)：沙褐与橄榄绿、低饱和黄昏、残破小镇、教堂钟楼、克制的纸张/金属质感 HUD。概念图的原始可运行网页也保留在 [docs/reference/02-trenchline.html](docs/reference/02-trenchline.html)。

## 画面

| 开始界面 | 实战画面 |
| --- | --- |
| ![开始界面](docs/screenshots/01-start-menu.png) | ![实战画面](docs/screenshots/02-gameplay.png) |
| **占领教堂山脊** | **任务结算** |
| ![占点](docs/screenshots/03-ridge-capture.png) | ![胜利](docs/screenshots/04-victory.png) |

以上四张图由 `node test/capture.mjs` 从真实运行的构建产物中截取。

## 立即游玩

**最快方式：直接双击打开 [index.html](index.html)。** 构建产物是单文件，CSS、JS、Three.js 全部内联，不需要联网或安装依赖。

也可以启动本地服务：

```powershell
npm install
npm run dev
# 打开 http://127.0.0.1:4173/
```

需要桌面版 Chrome / Edge，支持键盘鼠标与指针锁定。若集成显卡帧率不足，可在地址后加 `?quality=low` 降低渲染负担。

## 操作

| 按键 | 动作 |
| --- | --- |
| `W A S D` | 移动 |
| 鼠标 | 瞄准视角（点击“部署 DEPLOY”后锁定鼠标） |
| 鼠标左键 / `Space` | 半自动射击（M1 加兰德，8 发弹仓） |
| 鼠标右键 | 机瞄（ADS，收束准星并放大） |
| `R` | 换弹（约 1.9 秒） |
| `Shift` | 冲刺（机瞄/蹲伏/换弹时不可用） |
| `C` | 切换蹲伏 |
| `Q` | 使用绷带（+32 生命，共 2 条） |
| `M` | 静音 / 取消静音 |
| `Esc` | 暂停 / 释放鼠标 |

## 当前任务流程（v0.1）

1. **CLEAR THE LOWER VILLAGE**：沿主街推进，消灭 4 名步枪兵/斥候。
2. **TAKE THE CHURCH RIDGE**：进入教堂前的占点圈；圈内没有敌兵时开始占领（约 18 秒）。
3. **HOLD UNTIL RELIEF ARRIVES**：守住山脊 30 秒，期间会有两波增援（各 3 人）从教堂方向压上来。
4. **CROSSROADS SECURED**：结算击杀、得分、命中率、爆头数与用时。

玩家有 100 生命、2 条绷带；脱战约 6.5 秒后缓慢恢复。爆头 140 伤害、躯干 58、腿部 34；敌人满血 100。敌兵会利用视线开火、推进、在占点圈内形成“争夺”状态。

## v0.1 已实现

- 程序化 3D 残破欧洲小镇街道：两侧石屋立面、拱窗、断墙、教堂与钟楼、坦克残骸、沙袋掩体、瓦砾、烟尘与火光。
- 第一人称 M1 加兰德：腰射/机瞄、呼吸与移动摆动、后坐力、枪口焰、枪口烟、抛壳、换弹视觉。
- 完整战斗循环：指针锁定、WASD 移动、AABB 碰撞、半自动射击、射线命中、部位伤害、爆头、击杀反馈、受击/死亡/重开。
- 敌兵 AI：低多边形灰绿制服士兵、站立/推进/横移、LOS 遮挡、瞄准预告、射击与玩家受伤、倒地动画。
- 动态 HUD：任务卡、滑动罗盘、小队列表、血量/绷带/脉搏、弹药与弹仓格、敌人头顶标签、世界占点标记、任务进度条、击杀确认、阶段播报。
- 开始/暂停/阵亡/胜利覆盖层与完整结算数据。
- 全程序化 WebAudio 音效：风声、枪声、回声、换弹、脚步、命中、敌方枪声、负伤、电台、结算音乐。
- 单文件构建（`index.html`）与无头浏览器冒烟测试（`npm test`）。

## 工程结构

```
trenchline/
├─ index.html              # 构建产物：双击即可玩的单文件版本
├─ src/
│  ├─ main.js              # 主循环、玩家控制、射击、任务状态机、后期
│  ├─ world.js             # 程序化 3D 战场、光照、碰撞、粒子、出生点
│  ├─ weapon.js            # 第一人称 M1 加兰德模型与武器表现
│  ├─ enemies.js           # 敌兵模型、AI、命中盒、伤害
│  ├─ hud.js / style.css / template.html
│  ├─ audio.js             # 程序化音效
├─ build.mjs               # esbuild 打包并内联成单 HTML
├─ serve.mjs               # 本地静态服务器
├─ test/smoke.mjs          # 无头 Chrome 端到端冒烟测试
└─ docs/
   ├─ CONTRACTS.md         # 模块接口契约
   ├─ ROADMAP.md           # 后续迭代计划
   ├─ screenshots/         # 真实构建运行时的四张截图
   └─ reference/           # 最初的 UI 风格参考图与网页
```

## 构建与测试

```powershell
npm run build                         # 生成 index.html（单文件，可直接双击）
npm run build -- --minify             # 压缩版
npm test                              # 需要本机 Chrome/Edge；约十几秒
```

`npm test` 会启动无头 Chrome，通过 `?debug=1` 的测试 API 实际走完：部署 → 移动 → 爆头 → 两枪躯干击杀 → 换弹 → 清村转阶段 → 占点 → 两波增援 → 胜利 → 重开 → 包扎 → 阵亡 → 阵亡重试，并检查控制台无错误。`node test/capture.mjs` 则会重新拍摄上面的四张文档截图。

调试参数：
- `?debug=1`：暴露 `window.__TL`（部署、瞄准开火、传送、推进模拟时间、状态查询等）。
- `?quality=low`：关闭后处理、阴影与部分粒子，用于低配设备或自动化测试。

## 已知边界

- 这是 v0.1 的可玩原型，不是完整商业游戏：目前只有一张街道关卡、一个任务流程、一种玩家武器和一种主要敌兵模型。
- 所有美术由代码程序化生成（Three.js 几何 + Canvas 纹理），不是照片级写实，更接近“可玩的风格化概念图”。
- 没有存档、设置菜单、手柄支持或移动端触控；难度曲线也还没有做多档位。
- 音效全部由 WebAudio 合成，需要首次点击“部署”后才会启用（浏览器自动播放策略）。

后续方向见 [docs/ROADMAP.md](docs/ROADMAP.md)。
