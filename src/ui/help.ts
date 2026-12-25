// 模型说明与使用指南
import { h } from './dom';
import { PROCEDURES } from '../core/procedures';
import { CHANNELS } from '../core/channels';

export function helpView(): HTMLElement {
  const groups = [...new Set(CHANNELS.filter((c) => !c.hidden).map((c) => c.group))];
  const el = h('div', { class: 'help-inner' });
  el.innerHTML = `
<div class="eyebrow">About</div>
<h1>模型怎么算，<span class="hl">这里全部写明</span></h1>
<p>VDLab 是在浏览器里运行的整车动力学仿真平台，覆盖操纵稳定性、制动、动力性与平顺性。这一页列出坐标系、方程、每个子系统的假设，以及它做不到的事。方程是否解对，可以到「模型验证」页当场核对。</p>

<h2><span class="eyebrow">How to</span>使用方法</h2>
<table class="doc">
<tr><th>想做什么</th><th>怎么做</th></tr>
<tr><td>跑一个标准试验</td><td>「试验仿真」左侧点工况卡片打开工况库，选中就会运行。改参数后结果自动重算。</td></tr>
<tr><td>看改一个参数有什么影响</td><td>右侧「即时调校」拖滑块，曲线、指标和动画马上与原车叠加。满意后存为新车型。</td></tr>
<tr><td>找最优参数</td><td>「参数研究」做单参数扫描、双参数热力图或灵敏度排序。</td></tr>
<tr><td>对比几个方案</td><td>右侧「结果」里点「对比」，曲线叠加、指标并列，动画出现半透明对比车。</td></tr>
<tr><td>用实测轮胎数据</td><td>「车辆参数」→ 前 / 后轮胎 → 导入 .tir（MF5.2 / MF6.1）。</td></tr>
<tr><td>自己开</td><td>「实时驾驶」支持键盘、手柄和方向盘，过程可记录成仿真结果。</td></tr>
</table>
<h3>试验仿真页快捷键</h3>
<p><kbd>Ctrl</kbd> + <kbd>Enter</kbd> 运行，<kbd>空格</kbd> 播放，<kbd>←</kbd> <kbd>→</kbd> 逐帧（按住 <kbd>Shift</kbd> 跳 0.5 s），<kbd>1</kbd>–<kbd>8</kbd> 切换视角，<kbd>X</kbd> 透视底盘，<kbd>V</kbd> 轮胎力，<kbd>T</kbd> 轨迹，<kbd>F</kbd> 全屏。三维画面中拖拽旋转，滚轮缩放，<kbd>Shift</kbd> + 拖拽升降，双击复位。</p>

<h2><span class="eyebrow">Model</span>坐标系与自由度</h2>
<p>采用 ISO 8855：x 向前、y 向左、z 向上；横摆逆时针为正，侧倾左侧抬起为正，俯仰点头为正。车轮编号 <b>L1 / R1</b> 为前轴左 / 右，<b>L2 / R2</b> 为后轴左 / 右。</p>
<table class="doc">
<tr><th>子系统</th><th>状态</th><th>说明</th></tr>
<tr><td>簧上质量</td><td>6 自由度</td><td>三维刚体，四元数姿态，没有小角度假设，可以腾空和翻滚</td></tr>
<tr><td>非簧载质量</td><td>4 × 轮跳</td><td>轮心沿悬架运动学轨迹 p(z) 运动，几何顶起力由虚功原理得到</td></tr>
<tr><td>车轮旋转</td><td>4 × ω</td><td>驱动、制动、滚阻力矩与陀螺力矩；制动器按静摩擦钳位实现抱死</td></tr>
<tr><td>动力总成</td><td>发动机转速、档位、离合器</td><td>发动机转速是独立状态，换挡和闭锁时的惯量影响自然体现</td></tr>
<tr><td>轮胎瞬态</td><td>8 个松弛状态</td><td>松弛长度随载荷和滑移变化，可静止驻坡</td></tr>
<tr><td>转向系</td><td>柔度、摩擦</td><td>主销力矩使前轮产生弹性转角，并输出方向盘手力矩</td></tr>
<tr><td>制动系</td><td>管路压力、4 × 盘温</td><td>盘温由摩擦发热、热容和对流散热的能量平衡得到</td></tr>
</table>
<h3>运动方程</h3>
<p>用 Kane 法在车身坐标系列方程。每个车轮的轮跳加速度先被消去，剩下 6 × 6 对称正定方程组：</p>
<div class="eq">[ M<sub>s</sub> + Σ J<sub>i</sub>ᵀ m<sub>i</sub> P<sub>i</sub> J<sub>i</sub> ] · [ a ; ω̇ ] = F，　P<sub>i</sub> = I − c<sub>i</sub>c<sub>i</sub>ᵀ / (c<sub>i</sub>·c<sub>i</sub>)，　c<sub>i</sub> = dp<sub>i</sub>/dz</div>
<p>c 的侧向分量由侧倾中心高度和外倾变化率决定，纵向分量由抗俯仰率决定。积分用 0.5 ms 固定步长的半隐式欧拉法；轮胎松弛方程用指数积分，制动器、离合器、限滑差速器用隐式钳位，因此低速和抱死时也稳定。</p>

<h2><span class="eyebrow">Subsystems</span>子系统</h2>
<h3>轮胎：Magic Formula 6.1</h3>
<p>纯纵滑、纯侧偏、联合滑移、回正力矩、翻转力矩使用同一套 MF6.1 方程（Pacejka，第 3 版 4.3 节）。没有实测数据时，附着系数、刚度、拖距等设计参数会换算成 MF 系数。未实现胎压项和转弯滑移项。</p>
<h3>悬架</h3>
<p>轮心等效弹簧、缓冲块、压缩 / 复原分开的双斜率减振器、稳定杆、库仑摩擦。运动学含侧倾中心高度及其变化、外倾、轮跳转向、制动与驱动抗俯仰；弹性运动学含侧向力、回正力矩、制动力引起的前束和外倾变化。</p>
<h3>动力总成</h3>
<p>AT 为液力变矩器加闭锁离合器，DCT 为起步滑摩离合器，EV 为电机直驱并带能量回馈。差速器支持开式、粘性和带预紧的摩擦片限滑。四驱为固定扭矩分配。</p>
<h3>制动与主动安全</h3>
<p>ABS 为滑移率门限的减压 / 保压 / 增压三相控制，后轴低选，前轴带横摆力矩延迟；EBD 限制后轴压力；ESC 跟踪带滞后的线性参考横摆角速度，对单轮制动并降扭；TCS 降扭并对打滑轮制动。控制器直接读取真实滑移率和附着系数，不含传感器误差和状态估计。</p>
<h3>驾驶员</h3>
<p>转向采用 MacAdam 最优预瞄控制：用线性两自由度模型预测预瞄时间内的轨迹，解析求出使偏差平方和最小的转角，再经神经肌肉滞后与转速限制。车速为 PI 控制，带动力、制动和坡度前馈。</p>
<h3>路面</h3>
<p>三维路面由高程、法向和附着系数组成，支持坡度、超高、起伏赛道、凸块和 ISO 8608 随机路面。短波不平在接地印迹长度内加权平均，近似轮胎包容作用。</p>

<h2><span class="eyebrow">Procedures</span>试验工况</h2>
<table class="doc"><tr><th>工况</th><th>参考标准</th><th>说明</th></tr>
${PROCEDURES.map((p) => `<tr><td>${p.name}</td><td>${p.standard}</td><td>${p.description}</td></tr>`).join('')}
</table>

<h2><span class="eyebrow">Limits</span>做不到的事</h2>
<ul>
<li>悬架是集总 K&amp;C 参数，不是连杆与衬套组成的多体模型，不能用来算某根控制臂的受力。</li>
<li>车身为刚体，不含车架扭转和动力总成悬置。</li>
<li>轮胎与路面为单点接触加印迹平均，不适合计算过尖锐障碍物的载荷谱。</li>
<li>没有挂车、多轴车和自动驾驶传感器模型。</li>
<li>内置车型是典型量级的示例数据，不对应任何具体车型，也没有做过实车标定。用于工程判断前请换成实测参数，并用该车的试验数据校准。</li>
<li>工况按公开标准的要点实现，正式认证请以标准原文和认可实验室的结果为准。</li>
</ul>

<h2><span class="eyebrow">Channels</span>输出通道</h2>
<div class="chan-groups">
${groups.map((g) => `<div><h4>${g}</h4><ul>${CHANNELS.filter((c) => c.group === g && !c.hidden).map((c) => `<li><code>${c.key}</code>${c.label} <span class="dim">${c.unit}</span></li>`).join('')}</ul></div>`).join('')}
</div>
<div class="help-foot">VDLab · Yucheng Li · 全部计算在本地浏览器完成</div>`;
  return h('div', { class: 'view help-wrap' }, el);
}
