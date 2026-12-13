// QR 을 SVG 로 그린다. 그리는 일은 vendor/qrcode-generator-1.4.4(MIT, Kazuhiko Arase, 전역 qrcode)가 하고,
// 여기서는 index.html 이 그 스크립트를 불러왔는지 확인하고 SVG 문자열만 만든다. 바깥 통신 없음.
export function qrSvg(text, { cell = 3, margin = 2 } = {}) {
  const q = window.qrcode;
  if (typeof q !== 'function') return '';
  const qr = q(0, 'M');        // 0 = 글 길이에 맞춰 크기 자동, 오류 복원 M(15%)
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: cell, margin, scalable: true });
}
// 학생 코드 카드에 넣는 주소: 첫 화면이 #code= 를 읽어 코드 칸을 채운다
export const joinUrl = code => `${location.origin}/#code=${encodeURIComponent(code)}`;
