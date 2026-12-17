# TRENCHLINE v0.2 — 扩展契约（大肥鱼 QA 反馈修复版）

v0.1 已上线 GitHub，用户反馈 10 个问题。v0.2 目标：更大的地图、5 阶段约 10–15 分钟任务链、1/2/3 三武器槽（M1 / M1911 / 库克锐）、跳跃、弹药补给点、更精细画面、更真实的枪声、动态配乐、稳定鼠标视角、更自然的持枪手。

**Lead** 拥有：`src/main.js`, `build.mjs`, `serve.mjs`, `test/*`, `README.md`, `docs/*`（不含本文件以外由 agent 负责的文件）, 最终 `index.html`。  
队友只编辑自己的写作用域，不改别人的模块；接口不够可先按本契约实现并 message lead。所有代码都在本仓库内。所有资源必须程序化（Three.js 几何 / CanvasTexture / WebAudio），禁止外部图片、模型、音频、字体 URL。

## 一、统一关卡蓝图（world-v2）

世界是同一张连续大地图，街道主轴为 Z，玩家出生后在 (0, 64) 面向 −Z。5 个连续章节：

| # | 章节 | 区域（世界坐标） | 主要玩法 |
| --- | --- | --- | --- |
| 1 | village / 下村 | z 40..68，街道宽约 12–14m，两侧村屋 + 小院 | 消灭 6 名守军 |
| 2 | market / 集市广场 | 中心约 (0, 18)，宽 x∈[−17,17]，z∈[6,30]；西/东侧巷各有一个补给点 | 占点 A（0,18,r≈8，16s）+ 守 24s，两波各 3 人 |
| 3 | street / 主街 | z −27..5，x∈[−7,7] 主街，中段西侧岔巷有补给点 | 消灭 6 名守军，突破外围防线 |
| 4 | ridge / 教堂山脊 | 前庭中心约 (0,−42.5)，x∈[−12,12]，z −54..−30；左右墓园/侧墙；东侧补给点 | 占点 B（0,−42.5,r≈7.2，18s）+ 守 30s，两波各 3 人 |
| 5 | tower / 钟楼 | 教堂中殿内部，中心约 (0,−66)，可进入的厅堂 z −54..−80、x∈[−8,8]；有 WARDEN Boss；教堂正门/侧门 | 击杀 4 精英 + WARDEN；占点 C（0,−66,r≈5.8，20s）；最终守点 20s，入口来一波 4 人 |

- 全图范围约 x∈[−27,27]，z∈[−84,72]；`limits` 可给矩形外包，但**必须用 collider/围墙保证玩家只能在设计好的道路、广场、侧巷、教堂内部行走**，不能穿墙/出界。
- 广场是开放战场，有中央喷泉/雕像/摊位/沙袋/废弃车辆；街道更窄、掩体更密；教堂内部有柱列、长椅、祭坛、彩窗、烛光；空间节奏要有明显变化。
- 教堂必须真的有可进入的中殿（门洞至少 3.5m 宽、室内净高足够），区域 C 在室内；Boss 站在祭坛附近。
- 从出生点到各区、所有补给点都要可达；不要出现需要跳跃/翻越才能通过的必经路线（跳跃是玩家能力，但主路径保持步行可通）。
- 主街/广场/教堂之间用宽门洞或断墙相连；远景有残破钟楼/屋顶/烟柱，让地图看起来更大更有层次。

### world.js v2 API

```js
export function buildWorld(scene, renderer, options = {}) // options:{lowQuality}
```
返回：
```js
{
  colliders,                           // [{minX,maxX,minY,maxY,minZ,maxZ,tag}] 全部世界 AABB
  limits: {minX,maxX,minZ,maxZ},       // 外包矩形，约 x[-27,27], z[-84,72]；靠 colliders 收束可走区域
  start: {x:0, z:64},                  // 玩家出生点
  zones: {                             // 固定三处，必须按此坐标（允许 r 微调 ±.5）
    market: {x:0, z:18, radius:8.0},
    ridge:  {x:0, z:-42.5, radius:7.2},
    tower:  {x:0, z:-66, radius:5.8}
  },
  spawnPoints: {
    village:         [6 × {x,z}],      // z 40..56 左右，不贴脸（离出生点最近≥9m）
    marketDefenders: [4 × {x,z}],      // 广场内/掩体附近
    marketWaves:     [[3 × {x,z}], [3 × {x,z}]],  // 可从广场北口/侧巷/广场后侧出来
    street:          [6 × {x,z}],      // z 2..-25
    ridgeDefenders:  [3 × {x,z}],      // 教堂前庭/墓园
    ridgeWaves:      [[3 × {x,z}], [3 × {x,z}]],  // 从广场/主街方向压回来
    towerElites:     [4 × {x,z}],      // 教堂中殿内
    towerBoss:       {x, z},           // 祭坛附近，教堂内
    towerWave:       [4 × {x,z}]       // 教堂门口/侧门，最终守点增援
  },
  supplyPoints: [                      // 5 个，世界坐标；主程序据此显示弹药箱交互与补给
    {id:'market-west',  x,z, label:'MARKET CACHE'},
    {id:'market-east',  x,z, label:'EAST CACHE'},
    {id:'street-alley', x,z, label:'STREET CACHE'},
    {id:'ridge-east',   x,z, label:'RIDGE CACHE'},
    {id:'nave',         x,z, label:'NAVE CACHE'}
  ],
  raycast(origin, dir, maxDist=220),   // => null | {distance, point:Vector3, tag, kind:'world'|'ground'}
  segmentBlocked(a, b),                // 射线 AABB 阻挡（敌人 LOS 用）
  update(dt, time, playerPos),         // 粒子/火焰/尘埃；远处烟柱等
  setActiveZone(zoneId, mode='capture'), // zoneId: 'market'|'ridge'|'tower'|null；只高亮一个占点圈
  reset(),
}
```
- `zones` 三个区域必须有各自地面光环 + 细光柱（沿用 v0.1 的 subtle 风格，禁止大块亮幕布）；只有当前激活的显示。`mode` 可为 `'capture'|'hold'|'boss'`，可轻微改色。
- 补给箱要有明确造型与自发光/挂灯标识，且加入 collider（小箱体）。补给点坐标应是靠近箱体、能从 2.4m 外走到的位置，不能落在箱子或墙里。
- 主程序保留 `world.zone` 兼容访问（可返回 zones.ridge）。
- v0.1 的旧 API（`zone`, `setZoneActive`, 旧 spawnPoints）不要求保留；main.js 会被 lead 重写。
- 性能目标：正常画质 < 850 draw calls / < 350k tris；lowQuality < 450 draw calls。尽量实例化/合并几何；大世界靠 THREE 视锥裁剪和雾。6–9 盏灯以内。Camera far 将设为 420，天穹半径 ≥ 180。Fog 覆盖 150m 以上，确保 10 分钟路线看得见远景地标（教堂尖顶/钟楼）。
- 视觉升级（针对“画面精细度不够”）：
  * 更高分辨率程序化纹理（512/1024，石板、砂岩、砖、木、布、钟面、彩窗、海报/涂鸦），法线/凹凸或至少明暗层次；贴近墙面的污渍、弹孔、藤蔓/青苔/破损灰泥。
  * 更多可读道具与层次：集市棚布/木箱/推车/蔬果箱、广场喷泉/纪念像、街垒、垃圾桶/油桶、路灯/提灯、电线与旗幡、远处尖塔/烟柱、枯树/柏树、墓园墓碑与铁栏、教堂内长椅/祭坛/管风琴/吊灯/彩色玫瑰窗、蜡烛光、光束体积感。
  * 光照分层：暖色逆光黄昏、蓝灰阴影补光、屋顶/窗口局部暖光；教堂内部明显更暗+暖烛光，和室外有对比；可通过烘焙式点光/发光材质增强。
  * 真实感材质：木/铁/石粗糙度差异；水洼/喷泉反射；轮廓细节（檐口、窗框、木梁、扶壁、石阶）。
  * 任何发光的“占点圈/补给箱”不要过曝，尤其不要遮挡画面中央。
- 只改 `src/world.js`（如需独立纯函数/资源可在 `src/world/` 新文件，但首选单文件），不要引入任何外部资源。

## 二、weapon.js v2（三武器槽）

仍导出：
```js
export function createWeapon(camera, options = {}) // options:{lowQuality}
```
返回（在 v0.1 基础上扩展）：
```js
{
  group,
  getActive(),                              // 'rifle'|'pistol'|'kukri'
  setActive(type, { instant = false } = {}),// 切换显示组并播放 0.32s 掏出动画（instant 跳过动画）
  update(dt, state),                        // state:{time, speed, ads, lookDX, lookDY, reloading, reloadProgress, sprinting, grounded, vy, switching, switchProgress}
  fire(),                                   // 枪：后坐/枪口焰/烟/弹壳；刀：挥砍动画（主程序已经处理命中）
  melee(comboIndex = 0),                    // 可选：显式触发近战挥砍（与 fire 等价）
  startReload(duration), finishReload(),
  getMuzzleWorldPosition(target = new THREE.Vector3()), // 当前武器枪口/刀尖世界坐标
  get isReloadingVisual(),
  setVisible(visible),
}
```
- **主武器 M1 加兰德**：完整沿用/增强 v0.1 模型，ADS 准星对齐；重点是**把左手改自然**：手掌从下方托住下护木，四指从右侧环握、拇指在左侧，不要像拳头堵在准星/机匣前，也不要让手遮挡照门；袖口和前臂从画面右下角自然出画；手和枪的比例合理。木托要看得见；增强木纹、钢件高光、铆钉、枪带等细节。
- **副武器 M1911**：钢制滑套+枪管+准星/照门+击锤+握把护板+扳机护圈+弹匣底；持枪手（右手握把、食指在扳机护圈边）与左手托握（合理即可）；ADS 时滑套/照门居中，占屏小于主武器，位置偏右下；换弹时滑套后锁/弹匣下拉/复位分段动画，套筒后坐明显。
- **近战 库克锐（Kukri）**：内弯刀身（廓尔喀弯刀特征）、木柄+黄铜护手/铆钉、刀背与刃口高光、刃纹；右手反握或正握自然出刀；待机在右下；左键触发 0.38s 的斜劈/反手砍交替连段（combo 0/1），身体/手臂带动，刀光少许（小幅暖白拖尾即可）；不要夸张的发光特效。 
- 切换：三套组互斥可见；`setActive` 非 instant 时 0.32s 从画面下方抬入（主程序负责 input lockout ~0.34s）。换弹时也可切换（主程序取消换弹）；换弹/ADS 姿态要对每把枪独立正确。
- 听觉表现由 `audio.js` 负责，weapon 不碰声音。
- 姿态坐标自定，但要与主程序 FOV 配合：hip FOV 72；rifle ADS FOV 50；pistol ADS FOV 58；kukri 不 ADS（FOV 72）。`getMuzzleWorldPosition` 必须在 fire() 后立刻可用，返回当前后坐/摆动后的世界坐标。
- 性能：三套模型可见时总几何静态存在、仅切换 visible；每套 draw call 尽量 ≤ 16；共享几何/材质，纹理 Canvas 生成。lowQuality 减少粒子/点光。

## 三、enemies.js v2

沿用 v0.1 的 `EnemyManager`，但：
```js
constructor({ scene, colliders, zone, limits, getPlayer, audio, onEnemyKilled, onPlayerDamaged, onEnemyFired })
```
- `zone` 仍可以传（可选），但新增方法：
```js
aliveInZone(zone)   // 传 {x,z,radius}；返回圈内+0.8m 内存活敌人数；不传则用构造时 zone
```
  原来的 getter `aliveInZone` 改为方法；main 会调用 `enemies.aliveInZone(zoneObj)`。
- `spawn(def, opts)` 新增角色/类型：
  * `opts.role` 可以是 `'village'|'market'|'street'|'ridge'|'elite'|'hold'|'boss'`，另有 `opts.name`，`opts.advanceTo`，`opts.hp`（可选，默认 100）。
  * `name` 含 `WARDEN` 或 `role === 'boss'` → Boss：hp 420（除非显式 opts.hp 覆盖），体型略大（视觉 scale ≈1.12），深色军官大衣/帽/金色肩章或不同配色；命中盒随视觉尺寸等比（或至少头部中心/范围稍大，易被击中的上限）；使用自动武器 3 连发（每发间隔约 0.11s，每发独立 `onEnemyFired`、`onPlayerDamaged`，命中率略高），两轮间冷却 2.2–3.0s；BOSS 默认守在出生点附近，不推进（除非给 advanceTo）。`enemy.isBoss = true`。其他杂兵沿用 v0.1 三兵种。
  * 精英 `role:'elite'` 或 name 'GRENADIER'/'WARDEN' 区分；只要不破坏现有 `list` 字段。 
- `list` 里每个敌人快照保留 `{id,name,alive,hp,maxHp,state,role,isBoss,position,headPosition}`。
- 其余 API（raycast、applyDamage、alert、reset、update、aliveCount 等）保持不变。`aliveInZone` 的方法签名要更新。
- 地图更大、障碍更多：AI 的推进/卡位绕障仍需可靠；不要穿越 colliders / limits。敌人之间不要叠成一团（保持已有分离力即可）。 
- 模型可进一步增强布料/装备/头盔细节，但性能优先，避免超出 v0.1 太多（最多同时 ~12 人）。

## 四、hud.js / style.css / template.html v2

仍导出 `class HUD`，保留以下方法（语义扩展见下）：
```js
constructor()
bindHandlers({onDeploy,onResume,onRestart})
setMode(mode, payload={})       // menu|playing|paused|dead|victory；stats 同 v0.1
updateVitals({health,maxHealth,bandages,maxBandages,pulse})
updateCompass(degrees)
updateSquad({playerHealth})
updateTags(tags)                // 同 v0.1
updateWorldMarker(marker)       // null | {x,y,distance,label,state:'active'|'contested'}
hitmarker(kill=false, headshot=false, kind='gun') // kind:'gun'|'melee'（可同色/更粗）
damageFlash(intensity=1)
report(title, meta, tone='kill')
notify(title, subtitle, tone='info', duration=2600)
hint(text, duration=1800)
setMuted(muted)
```
**新/改造 API：**
```js
updateMission(state)
// state = {
//   stamp: 'PHASE 02 / 05',
//   title: 'CAPTURE MARKET SQUARE',
//   subtitle: 'Break the outer line. Seize the square.',
//   objectives: [ { text:'Clear the lower village', state:'done'|'active'|'pending', status:'COMPLETE'|'ACTIVE · 4 / 6'|'PENDING' }, ... ],
//   hostiles: 7 | null,     // 当前存活敌人数
//   kills: 3, quota: 10,    // 左下 "KILLS 03 / 10"（当前章节的击杀/本章配额）
//   bar: null | {
//     kicker: 'OBJECTIVE // MARKET SQUARE',
//     label: 'CAPTURE THE SQUARE',
//     state: 'active'|'contested'|'outzone'|'hold'|'boss',
//     stateText: 'HOLDING THE SQUARE' | 'CONTESTED — CLEAR THE ZONE' | 'RETURN TO THE SQUARE' | 'HOLDING THE SQUARE' | 'KILL THE WARDEN',
//     valueText: '42%' | '27S' | '3 / 5',
//     sub: 'HOSTILES IN ZONE — CLEAR THEM NOW',
//     progress: 0..1,         // 进度条填充比例（无则 0）
//     mode: 'capture'|'hold'|'hunt'
//   }
// }
```
  - 目标行改为**动态渲染 objectives 数组**（3–5 行均可，卡片高度自适应或固定能容纳 5 行），不能用旧的固定 3 行逻辑。完成态打勾；active 高亮。 
  - 新的任务条按 `bar` 数据渲染：kicker/label/stateText/valueText/sub/progress 全部来自数据，class 按 state 改色（contested 红、outzone 琥珀、hold 金、boss 暗红）。没有 bar 时隐藏。
  - `updateMission` 不再依赖旧 phase 字段，不传 objectives/bar 时容错即可。
```js
updateAmmo({ slot, name, shortName, type:'gun'|'melee', clip, clipSize, reserve, reloading, reloadProgress })
// 枪：目前显示方式不变（大数字 / reserve，8 或 7 个 pips 由 clipSize 决定，SEMI 标签）
// 刀：slot:3, name:'KUKRI', shortName:'KUKRI', type:'melee', clip:null, clipSize:null, reserve:null → 大号显示 “∞” 或 “刀”，隐藏/清空 pips，显示 “MELEE · 近战” 与 [1][2][3] 切枪提示
updateLoadout({ active, slots:[ {index:1, shortName:'M1', name:'M1 GARAND', active:true}, {index:2,...}, {index:3,...} ] })
// 右下弹药卡内或上方显示 1/2/3 武器槽条：三个 chip 显示键位数字 + 武器短名；当前槽高亮；刀槽可显示“近战”
updatePrompt(prompt) // null | { visible:true, key:'E', title:'补给弹药与绷带', subtitle:'MARKET CACHE · 2.1M', ready:true, progress:0..1 }
// 屏幕中下方、任务条之上：一个战术提示框，显示键帽 [E] + 标题 + 副标题；ready=false 时显示冷却进度/“补给中…”（进度条可用）
updateBoss(boss) // null | { name:'WARDEN', title:'钟楼守备官', hp:312, maxHp:420, phase:1 }
// 顶部罗盘下方（或屏幕上方中央）Boss 血条：名字/头衔 + 长血条 + 百分比；无 Boss 或 null 时隐藏
```
- **开始/暂停/死亡/胜利界面更新**：
  * 开始页保留原有电影质感，副标题/简报改成新任务（5 个阶段：下村 → 集市广场 → 主街防线 → 教堂山脊 → 钟楼），明确“10–15 分钟完整任务 · 5 个阶段 · 3 种武器 · 可补给”。
  * 操作说明更新为：`W A S D` 移动 / `鼠标` 瞄准 / `左键` 攻击 / `右键` 机瞄 / `空格` 跳跃 / `SHIFT` 冲刺 / `C` 蹲伏 / `1 2 3` 主武器·副武器·库克锐 / `R` 装填 / `E` 补给 / `Q` 绷带 / `M` 静音 / `ESC` 暂停。
  * 暂停、死亡、胜利文案提一下新内容；stats 仍用 {kills,score,accuracy,elapsed,headshots} 五格（字符串或数字都兼容）。
- 保留 v0.1 的视觉语言（骨白/沙褐/琥珀/橄榄、切角暗玻璃、动态罗盘、20 格血条、target tag、hit marker、grain/vignette）。在 v0.1 基础上做增量改造，不要推倒重来到不像同一个 HUD。
- 保留 #app 的 pointer-events 修复（`#app{pointer-events:none}`、`.overlay.visible{pointer-events:auto}`）、pause tip `.is-warning` 等 lead 已加的修复；所有按钮 `pointer-events:auto`。
- 只写 `src/hud.js`、`src/style.css`、`src/template.html`。不要依赖 Three/DOM 之外的资源。HUD API 必须容错（部分字段undefined不报错）。测试：esbuild 语法检查 + 自己的 HUD API 测试（可选 Playwright）。

## 五、audio.js v2（全新独立所有权）

由 `audio-dev` 重写 `src/audio.js`，保留 export `class AudioEngine` 及现有方法名（main 和 enemies 会调用）：
```js
init(), resume(), toggleMute(), setMuted(bool), shot(), dryFire(), reload(duration),
hitMarker(kill,headshot), playerHit(), enemyShot(distance,pan), impact(kind), footstep(surface,sprinting),
bandage(), ui(kind), radio(), victory(), death(), setAmbienceVolume(v)
```
新增：
```js
pistolShot(), meleeSwing(), meleeHit(kind='flesh'|'metal'), weaponSwitch(),
jump(), land(strength), resupply(), bossAlert(),
setMusicIntensity(level)   // 0 exploration, 1 combat, 2 boss/final
setMusicDucked(bool)       // 暂停时压低
setMusicEnabled(bool)
updateMusic(time)          // 主程序每帧调用（若你用内部 setInterval 调度可空实现）
```
- **枪声重做（重点）**：v0.1 的 shot() 太尖太电子。需要“真实栓动/半自动步枪枪声”：极短高频爆裂瞬态 + 中频枪膛冲击 + 80–120Hz 低频胸腔冲击 + 轻微机械枪机声 + 0.8–1.4s 的山谷回声尾音（卷积混响或多层延迟）；用 waveshaper 软饱和 + compressor 防止破音。整体响度要适中（不要爆音/糊成白噪）。M1911 手枪声更短更脆、低频少、无长尾（0.35s 左右）。`enemyShot` 根据距离调整音量与低通，加入乒乓/单声道简化。 
- **背景音乐（重点）**：完全 WebAudio 程序化生成，首次 `init()` 后自动开始，可随 `setMusicIntensity` 无缝切换层次；循环不要有明显接缝。建议 72–84 BPM、D 小调，8 小节循环，低音弦乐长音+管乐动机+军鼓/低鼓节奏+深色氛围毯；intensity 0 只有铺底/稀疏旋律（音量较低，不盖过环境），1 加入行进鼓与弦乐 ostinato，2 加入铜管强化/更重鼓点。用 ConvolverNode 生成雨林/山谷式混响尾音（指数衰减噪声 IR）。音乐总线独立 GainNode，总音量约 0.18–0.28，测试确保不削波。M 静音时所有声音静音；暂停时 duck 到约 35%。胜利/阵亡时淡出/让位给 sting。`updateMusic(time)` 必须能在隐藏标签页/无 requestAnimationFrame 下继续调度（推荐内部 setInterval 25ms lookahead scheduler；若用 interval，注意清理）。 
- 其他新音效：`meleeSwing()` 破风嗖声 + 布/金属摩擦；`meleeHit()` 湿润厚实（flesh）或金属叮（metal）；`weaponSwitch()` 挂带/枪机轻响；`jump()` 蹬地/装备晃动、`land(strength)` 落地闷响；`resupply()` 木箱/金属扣/弹药装填声；`bossAlert()` 低频铜管/鼓声。 
- `setMuted` 不改音乐开关状态。所有方法要防御 `ctx` 未初始化（直接 return）。可用 OfflineAudioContext 单测（检查不抛错、无 NaN、峰值不爆）。 
- 只改 `src/audio.js`。

## 六、postfx.js（全新，由 fx-dev 所有）

```js
export function createPostFX(renderer, scene, camera, { lowQuality = false } = {})
```
返回：
```js
{
  enabled,                  // false 表示 lowQuality 直出，无需 composer
  render(dt, time),         // 执行 composer.render() 或 renderer.render
  setSize(width, height, pixelRatio),
  setDamage(v),             // 受击/低血边缘暗角，0..1
  setFlash(v),              // 枪口/爆炸瞬时亮度或白闪，0..1
  dispose()
}
```
- 正常画质（默认）：`EffectComposer` + `RenderPass` + 轻柔 `UnrealBloomPass` + `OutputPass` + 自定义最终调色 ShaderPass；打磨“胶片战争片”质感：暖高光/冷青阴影、轻度对比/S 曲线、边缘轻微色散、暗角、动态胶片颗粒、轻微锐化、受击红色边缘耦合 `setDamage`。可加 SMAA/FXAA（若稳定有效）。是否加 GTAO/SSAO 由你评估性能与稳定性；若加，必须测试无 shader 编译错误且帧率不明显崩坏，必要时用 `?quality=high` 才启用。
- lowQuality=true：直接 `renderer.render(scene,camera)`（可保留 1 个轻量调色/暗角 pass，或不用 composer），不做 bloom/AO，不引入错误。 
- 注意 Three.js 0.187.0 API：`OutputPass` 负责 tone mapping & sRGB；自定义 ShaderPass 放在 OutputPass 之后时不要重复采样/重复色调映射导致过曝；可用 `renderer.toneMapping` 保留 ACES。Lead 会在初始化时设置好 renderer.toneMapping/exposure/outputColorSpace/shadowMap，postfx 不要改这些（可读）。
- 必须自测：用临时 esbuild `entry` 导入你的模块，Playwright 无头 Chrome 打开，分别 normal 和 `quality=low` 截图；确认没有 `THREE.WebGLProgram` 编译错误、无 console error。截图/测试脚本放系统临时目录，不入库。只写 `src/postfx.js`。
- 你可以给 lead 发消息说明推荐的 composer 参数/已知性能限制。

## 七、主程序约定（lead 实现，供队友了解数据流）

- 全局状态 player 包含：`position, eye, velocity, vy, grounded, yaw, pitch, ...; slots: { rifle:{clip,clipSize,reserve,reserveMax,reloading...}, pistol:{...}, melee }; activeSlot: 1|2|3; switching...`
- 章节流程：见第一节；`market`/`ridge` 占点 → 守点 24/30s（两波）；`tower` 杀精英+Boss → 占点 20s → 守点 20s（入口一波）。`world.setActiveZone(zoneId,'capture'|'hold'|'boss')`。 
- 鼠标视角：切换锁定后忽略 120ms 内的偏移、单次事件 |movementX/Y| 上限 95px、事件间隔 >160ms 的首个事件丢弃，防止视角瞬移。
- 跳跃：Space，重力 -23，起跳速度 7.4，眼睛高度 1.68 + jumpY；FOV/后坐力逻辑与 v0.1 相同。 
- 交互：E 在距任意 supplyPoint ≤2.6m 时补给：两把枪填满弹匣与备弹至 reserveMax，绷带回满（3），生命 +25（上限 100）；每个箱子独立冷却 35s。HUD `updatePrompt` 显示。 
- 鼠标左键 / Space 不再绑定射击：Space 只负责跳跃；左键 = 开火/挥刀。 
- 主程序集成 postfx / weapon / enemies / world 新 API，并更新测试与文档。

## 协作规则

- 每个 teammate 先读本文件与自己的旧文件，再用 team_task_get/claim 认领对应任务。只改契约内的文件；完成 `node --check`/`esbuild`/自测后 `team_task_update complete`，通过 `send_message` 给 lead 汇报：实际导出的 API、关键坐标/参数、已知问题、自测证据。
- 遇到跨模块矛盾先发消息给 lead，不要自己改别人文件。所有写入必须局限在本仓库内。
