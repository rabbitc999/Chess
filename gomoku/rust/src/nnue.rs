//! NNUE（Efficiently Updatable Neural Network）评估网络 —— 零第三方依赖实现。
//!
//! 结构（与 Pikafish / Stockfish 同构，规模为浏览器也可承受的轻量版）：
//!   稀疏特征 φ(s) ∈ {0,1}^F  （棋子-格子，随走子增量变化）
//!     └─ 累加器 acc[p] = bias + Σ_{f∈active(p)} W[f]     （p = 红/黑双视角）
//!          └─ SCReLU(x) = clamp(x,0,QA)^2 / QA
//!               └─ h = SCReLU(acc[stm]) - SCReLU(acc[ntm])
//!                    └─ V = Σ_i out_w[i]·h[i] + out_b
//!
//! 训练：给定样本 (active_stm, active_ntm, target)，用 Adam 做监督拟合。
//!       target 由搜索自举（search bootstrap）产生，终局用胜负锚定。
//! 推理：evaluate_active() 从两组活跃特征计算局面分；随走子增量更新累加器。

use std::fs;
use std::path::Path;

pub const L1: usize = 32;
pub const QA: f32 = 16.0;
pub const FEATURES: usize = 450; // 2 视角色 × 225 点（黑方视角镜像）

/// SCReLU 激活：把 x 裁剪到 [0,QA] 后平方再除以 QA（NNUE 常用激活）
#[inline]
pub fn screlu(x: f32) -> f32 {
    let c = x.max(0.0).min(QA);
    c * c / QA
}
/// SCReLU 在 x 处的导数；x 在 (0,QA) 外梯度为 0
#[inline]
fn screlu_grad(x: f32) -> f32 {
    if x > 0.0 && x < QA { 2.0 * x / QA } else { 0.0 }
}

/// NNUE 网络参数：特征权重/偏置与输出权重/偏置
#[derive(Clone, Debug)]
pub struct Network {
    pub feature_w: Vec<f32>,   // [FEATURES * L1]
    pub feature_b: [f32; L1],
    pub out_w: [f32; L1],
    pub out_b: f32,
}

impl Network {
    /// 小规模随机初始化（对称破缺，避免两支累加器完全相同）
    pub fn random(seed: u64) -> Self {
        let mut s = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        let mut next = || { s ^= s << 13; s ^= s >> 7; s ^= s << 17; s as f64 / u64::MAX as f64 };
        let mut fw = Vec::with_capacity(FEATURES * L1);
        for _ in 0..FEATURES * L1 {
            fw.push(((next() - 0.5) * 0.02) as f32);
        }
        Network { feature_w: fw, feature_b: [0.0; L1], out_w: [0.02; L1], out_b: 0.0 }
    }

    /// 由两组活跃特征（红方视角、黑方视角）累加出评估分，单位：兵=1。
    pub fn evaluate_active(&self, stm: &[usize], ntm: &[usize]) -> f32 {
        let mut a = self.feature_b;
        let mut b = self.feature_b;
        for &f in stm {
            let base = f * L1;
            for i in 0..L1 { a[i] += self.feature_w[base + i]; }
        }
        for &f in ntm {
            let base = f * L1;
            for i in 0..L1 { b[i] += self.feature_w[base + i]; }
        }
        let mut v = self.out_b;
        for i in 0..L1 {
            v += self.out_w[i] * (screlu(a[i]) - screlu(b[i]));
        }
        v
    }

    /// 序列化网络为 JSON：l1/qa/features 及四组权重偏置数组
    pub fn to_json(&self) -> String {
        let f = |x: f32| format!("{:.5}", x);
        let fw = self.feature_w.iter().map(|&x| f(x)).collect::<Vec<_>>().join(",");
        let fb = self.feature_b.iter().map(|&x| f(x)).collect::<Vec<_>>().join(",");
        let ow = self.out_w.iter().map(|&x| f(x)).collect::<Vec<_>>().join(",");
        format!(
            "{{\"l1\":{},\"qa\":{},\"features\":{},\"feature_weights\":[{}],\"feature_bias\":[{}],\"output_weights\":[{}],\"output_bias\":{}}}",
            L1, QA as i32, FEATURES, fw, fb, ow, f(self.out_b))
    }

    /// 从 JSON 解析网络；特征权重/偏置/输出权重长度不符时返回 None
    pub fn from_json(text: &str) -> Option<Self> {
        let arr = |key: &str| -> Option<Vec<f32>> {
            let needle = format!("\"{}\"", key);
            let at = text.find(&needle)? + needle.len();
            let rest = text[at..].trim_start();
            let rest = rest.strip_prefix(':')?.trim_start();
            let rest = rest.strip_prefix('[')?;
            let end = rest.find(']')?;
            Some(rest[..end].split(',').filter_map(|s| s.trim().parse().ok()).collect())
        };
        let scalar = |key: &str| -> Option<f32> {
            let needle = format!("\"{}\"", key);
            let at = text.find(&needle)? + needle.len();
            let rest = text[at..].trim_start();
            let rest = rest.strip_prefix(':')?.trim_start();
            let end = rest.find(|c: char| c == ',' || c == '}').unwrap_or(rest.len());
            rest[..end].trim().parse().ok()
        };
        let fw = arr("feature_weights")?;
        if fw.len() != FEATURES * L1 { return None; }
        let fb = arr("feature_bias")?;
        let ow = arr("output_weights")?;
        if fb.len() != L1 || ow.len() != L1 { return None; }
        let mut n = Self::random(1);
        n.feature_w = fw;
        n.feature_b.copy_from_slice(&fb);
        n.out_w.copy_from_slice(&ow);
        n.out_b = scalar("output_bias").unwrap_or(0.0);
        Some(n)
    }
}

/// 一条训练样本：双视角活跃特征 + 目标分（兵=1）
#[derive(Clone)]
pub struct Sample {
    pub stm: Vec<usize>,
    pub ntm: Vec<usize>,
    pub target: f32,
}

/// Adam 训练器（稠密梯度累加，零依赖）
pub struct Trainer {
    net: Network,
    m_fw: Vec<f32>, v_fw: Vec<f32>,
    m_fb: [f32; L1], v_fb: [f32; L1],
    m_ow: [f32; L1], v_ow: [f32; L1],
    m_ob: f32, v_ob: f32,
    t: u32,
    lr: f32,
}

impl Trainer {
    /// 用给定网络与学习率构造 Adam 训练器，动量/二阶矩初值为 0
    pub fn new(net: Network, lr: f32) -> Self {
        let n = FEATURES * L1;
        Trainer {
            net, m_fw: vec![0.0; n], v_fw: vec![0.0; n],
            m_fb: [0.0; L1], v_fb: [0.0; L1],
            m_ow: [0.0; L1], v_ow: [0.0; L1],
            m_ob: 0.0, v_ob: 0.0, t: 0, lr,
        }
    }

    /// 在样本集上训练若干轮；返回训练前后均方误差
    pub fn fit(&mut self, samples: &[Sample], epochs: usize) -> (f32, f32) {
        let before = self.mse(samples);
        let b1 = 0.9f32; let b2 = 0.999f32; let eps = 1e-8f32;
        for _ in 0..epochs {
            let mut g_fw = vec![0.0f32; FEATURES * L1];
            let mut g_fb = [0.0f32; L1];
            let mut g_ow = [0.0f32; L1];
            let mut g_ob = 0.0f32;

            for s in samples {
                let mut a = self.net.feature_b;
                let mut b = self.net.feature_b;
                for &f in &s.stm { let base = f * L1; for i in 0..L1 { a[i] += self.net.feature_w[base + i]; } }
                for &f in &s.ntm { let base = f * L1; for i in 0..L1 { b[i] += self.net.feature_w[base + i]; } }
                let mut pred = self.net.out_b;
                for i in 0..L1 { pred += self.net.out_w[i] * (screlu(a[i]) - screlu(b[i])); }
                let d = 2.0 * (pred - s.target) / samples.len() as f32;

                g_ob += d;
                for i in 0..L1 {
                    let h = screlu(a[i]) - screlu(b[i]);
                    g_ow[i] += d * h;
                    let dh = d * self.net.out_w[i];
                    let ga = dh * screlu_grad(a[i]);
                    let gb = -dh * screlu_grad(b[i]);
                    g_fb[i] += ga + gb;
                    for &f in &s.stm { g_fw[f * L1 + i] += ga; }
                    for &f in &s.ntm { g_fw[f * L1 + i] += gb; }
                }
            }

            self.t += 1;
            let (c1, c2) = (1.0 - b1.powi(self.t as i32), 1.0 - b2.powi(self.t as i32));
            for j in 0..FEATURES * L1 {
                self.m_fw[j] = b1 * self.m_fw[j] + (1.0 - b1) * g_fw[j];
                self.v_fw[j] = b2 * self.v_fw[j] + (1.0 - b2) * g_fw[j] * g_fw[j];
                self.net.feature_w[j] -= self.lr * (self.m_fw[j] / c1) / ((self.v_fw[j] / c2).sqrt() + eps);
            }
            for i in 0..L1 {
                self.m_fb[i] = b1 * self.m_fb[i] + (1.0 - b1) * g_fb[i];
                self.v_fb[i] = b2 * self.v_fb[i] + (1.0 - b2) * g_fb[i] * g_fb[i];
                self.net.feature_b[i] -= self.lr * (self.m_fb[i] / c1) / ((self.v_fb[i] / c2).sqrt() + eps);
                self.m_ow[i] = b1 * self.m_ow[i] + (1.0 - b1) * g_ow[i];
                self.v_ow[i] = b2 * self.v_ow[i] + (1.0 - b2) * g_ow[i] * g_ow[i];
                self.net.out_w[i] -= self.lr * (self.m_ow[i] / c1) / ((self.v_ow[i] / c2).sqrt() + eps);
            }
            self.m_ob = b1 * self.m_ob + (1.0 - b1) * g_ob;
            self.v_ob = b2 * self.v_ob + (1.0 - b2) * g_ob * g_ob;
            self.net.out_b -= self.lr * (self.m_ob / c1) / ((self.v_ob / c2).sqrt() + eps);
        }
        (before, self.mse(samples))
    }

    /// 计算样本集上的均方误差（预测分与目标分之差的平方均值）
    pub fn mse(&self, samples: &[Sample]) -> f32 {
        if samples.is_empty() { return 0.0; }
        let mut e = 0.0;
        for s in samples {
            let v = self.net.evaluate_active(&s.stm, &s.ntm);
            e += (v - s.target) * (v - s.target);
        }
        e / samples.len() as f32
    }

    /// 返回当前训练后的网络副本
    pub fn network(&self) -> Network { self.net.clone() }
}

/// 将 NNUE 网络写入权重 JSON（合并进现有 linear 权重文件）。
/// 先移除可能存在的旧 nnue 字段，避免重复键导致前后端解析不一致。
pub fn merge_into_weights(linear_json: &str, net: &Network) -> String {
    let cleaned = strip_nnue_field(linear_json);
    let nnue = format!(",\n  \"nnue\": {}", net.to_json());
    if let Some(pos) = cleaned.rfind('}') {
        let mut s = cleaned;
        s.insert_str(pos, &nnue);
        s
    } else {
        format!("{{{}}}", net.to_json())
    }
}

/// 从 JSON 中移除所有 "nnue" 字段（括号配对扫描，保留其余字段原样）
fn strip_nnue_field(json: &str) -> String {
    let mut cur = json.to_string();
    // 反复删除第一个 nnue 字段，直到没有为止
    loop {
        let Some(key) = cur.find("\"nnue\"") else { break; };
        let Some(colon) = cur[key..].find(':') else { break; };
        let val_start = key + colon + 1;
        let bytes = cur.as_bytes();
        let mut i = val_start;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() { i += 1; }
        if i >= bytes.len() || bytes[i] != b'{' { break; }
        let mut depth = 0i32;
        let mut in_str = false;
        let mut esc = false;
        let mut end = i;
        while end < bytes.len() {
            let c = bytes[end];
            if in_str {
                if esc { esc = false; }
                else if c == b'\\' { esc = true; }
                else if c == b'"' { in_str = false; }
            } else {
                if c == b'"' { in_str = true; }
                else if c == b'{' { depth += 1; }
                else if c == b'}' { depth -= 1; if depth == 0 { end += 1; break; } }
            }
            end += 1;
        }
        let mut del_start = key;
        let before = cur[..key].trim_end();
        if before.ends_with(',') { del_start = before.len() - 1; }
        let mut out = String::new();
        out.push_str(&cur[..del_start]);
        out.push_str(&cur[end..]);
        cur = out;
    }
    cur
}

/// 从权重文件文本中加载 NNUE 网络（转发到 Network::from_json）
pub fn load_nnue(text: &str) -> Option<Network> {
    Network::from_json(text)
}

/// 把文本写入文件，自动创建父目录；失败返回错误信息
pub fn save_text(path: &str, text: &str) -> Result<(), String> {
    if let Some(p) = Path::new(path).parent() { let _ = fs::create_dir_all(p); }
    fs::write(path, text).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 测试辅助：由双视角特征与目标分构造一条样本
    fn sample(stm: &[usize], ntm: &[usize], target: f32) -> Sample {
        Sample { stm: stm.to_vec(), ntm: ntm.to_vec(), target }
    }

    /// SCReLU 的形状：负数归零、区间内平方、超过 QA 饱和
    #[test]
    fn screlu_shape() {
        assert_eq!(screlu(-1.0), 0.0);
        assert_eq!(screlu(QA / 2.0), (QA / 2.0) * (QA / 2.0) / QA);
        assert_eq!(screlu(QA * 2.0), QA); // 饱和
    }

    /// NNUE JSON 序列化后能解析回来
    #[test]
    fn json_roundtrip() {
        let n = Network::random(7);
        let s = n.to_json();
        let back = Network::from_json(&s).expect("应能解析 NNUE JSON");
        assert_eq!(back.feature_w.len(), FEATURES * L1);
        for i in (0..FEATURES * L1).step_by(377) {
            assert!((back.feature_w[i] - n.feature_w[i]).abs() < 1e-3);
        }
    }

    /// 训练应降低均方误差
    #[test]
    fn training_reduces_mse() {
        let net = Network::random(3);
        let samples: Vec<Sample> = (0..24)
            .map(|k| sample(&[k * 3], &[k * 3 + 1], 0.1 * k as f32 - 1.0))
            .collect();
        let mut tr = Trainer::new(net, 0.05);
        let (before, after) = tr.fit(&samples, 24);
        assert!(after < before, "训练应降低 MSE: {} -> {}", before, after);
    }

    /// 合并 NNUE 字段应保留原有线性权重字段
    #[test]
    fn merge_keeps_linear_fields() {
        let lin = "{\"material\":[0,1],\"pst\":[0,1]}\n";
        let merged = merge_into_weights(lin, &Network::random(1));
        assert!(merged.contains("\"material\""));
        assert!(merged.contains("\"nnue\""));
        assert!(Network::from_json(&merged).is_some());
    }
}
