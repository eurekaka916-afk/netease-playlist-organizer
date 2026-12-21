// 二维码 SVG 生成：使用打包在 vendor/ 下的 qrcode-generator（MIT），不依赖任何外部 CDN。
import qrcode from "../vendor/qrcode-generator.mjs";

/** 字节模式、纠错等级 M、版本自适应；返回可缩放的内联 SVG 字符串。 */
export function renderQrSvg(text) {
  const qr = qrcode(0, "M");
  qr.addData(text, "Byte");
  qr.make();
  return qr.createSvgTag({ cellSize: 8, margin: 32, scalable: true, alt: "网易云登录二维码" });
}

/** 供测试：返回模块矩阵（true 为深色）。 */
export function qrMatrix(text) {
  const qr = qrcode(0, "M");
  qr.addData(text, "Byte");
  qr.make();
  const n = qr.getModuleCount();
  const rows = [];
  for (let r = 0; r < n; r++) {
    const row = [];
    for (let c = 0; c < n; c++) row.push(qr.isDark(r, c));
    rows.push(row);
  }
  return rows;
}
