'use strict';
/**
 * 最小 Zabbix API 模拟器 —— 仅用于本地验证「Zabbix 连接」的成功路径。
 *
 * 真实 Zabbix 未必可达（如前置网关只放行部分方法），但连接向导的
 * 成功分支必须能被验证。这个模拟器实现平台用到的三个方法：
 *   apiinfo.version / user.login / host.get
 *
 * 用法：node test/mock-zabbix-api.js [端口]
 * 打印：实际监听的端口
 */

const http = require('http');

const PORT = Number(process.argv[2]) || 0;
const USER = process.env.MOCK_USER || 'Admin';
const PASS = process.env.MOCK_PASS || 'zabbix';

const HOSTS = [
  { hostid: '10084', host: '核心交换机-CORE-01' },
  { hostid: '10085', host: '汇聚交换机-AGG-01' },
  { hostid: '10086', host: 'Web服务器-WEB-01' }
];

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    let payload;
    try {
      payload = JSON.parse(body || '{}');
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: 0 }));
      return;
    }
    const id = payload.id || 0;
    const method = payload.method;
    const params = payload.params || {};
    const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');

    const send = (obj) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(Object.assign({ jsonrpc: '2.0', id }, obj)));
    };

    if (method === 'apiinfo.version') {
      send({ result: '8.0.0' });
      return;
    }
    if (method === 'user.login') {
      if (params.username === USER && params.password === PASS) {
        send({ result: 'mock-session-token-123' });
      } else {
        send({
          error: {
            code: -32500,
            message: 'Application error.',
            data: 'Incorrect user name or password or account is temporarily blocked.'
          }
        });
      }
      return;
    }
    if (method === 'host.get') {
      if (!auth) {
        send({ error: { code: -32602, message: 'Invalid params.', data: 'Not authorized.' } });
        return;
      }
      if (params.countOutput) {
        send({ result: String(HOSTS.length) });
        return;
      }
      send({ result: HOSTS });
      return;
    }
    send({ error: { code: -32601, message: 'Method not found: ' + method } });
  });
});

server.listen(PORT, '127.0.0.1', () => {
  const addr = server.address();
  console.log('MOCK_ZABBIX_PORT=' + addr.port);
  console.log('MOCK_ZABBIX_URL=http://127.0.0.1:' + addr.port + '/api_jsonrpc.php');
});
