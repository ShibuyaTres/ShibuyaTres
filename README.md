# ShibuyaTres（渋谷三分天下）

版番号は server/version.js、変更履歴は CHANGELOG.md。

## 起動
Node.js 18以上。追加インストールは不要です。

    npm start            # http://localhost:3000
    PORT=8080 npm start  # ポートを変える場合

- index.html を直接開いても動きません。必ずサーバー経由で開きます。
- 同じWi-Fiのスマホからは http://（PCのIPアドレス）:3000 で参加できます。
- `?room=名前` で部屋を分けます。1部屋に最大90人（1勢力30人）、空いた枠はAIです。
- 試合中の参加もできます。抜けた枠はAIが引き継ぎます。
- インターネットに公開するときは HTTPS（wss）を終端するリバースプロキシの後ろに置いてください。

## 構成
| 場所 | 内容 |
|---|---|
| server/sim.js | ゲーム本体（移動・経路・AI・戦闘・占領・スコア・勝敗） |
| server/map.js | 勢力・エリア定義と地図生成 |
| server/index.js | 配信、部屋、30Hzの進行、毎秒15回の状態送信 |
| server/ws.js | WebSocket（依存なし） |
| public/client.js | 描画・音・カメラ・入力の送信 |
