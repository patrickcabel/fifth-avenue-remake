// Simulates a Vapi tool-calls webhook against the live tool endpoint.
// Usage (PowerShell):
//   $env:VAPI_WEBHOOK_SECRET='your-32+-char-secret'; node work/test-vapi-live.cjs
// Optional: $env:VAPI_TOOL_URL='https://your-service.onrender.com/vapi/tools'
const url = process.env.VAPI_TOOL_URL || 'https://fifth-avenue-demo.onrender.com/vapi/tools';
const secret = process.env.VAPI_WEBHOOK_SECRET;
if (!secret || secret.length < 32) {
  console.error('Set VAPI_WEBHOOK_SECRET (32+ characters) in your environment first.');
  process.exit(1);
}
const callId = 'test-call-' + Date.now().toString(36);
const payload = {
  message: {
    type: 'tool-calls',
    call: { id: callId },
    toolCallList: [
      { id: 'tc-1', function: { name: 'get_pickup_status', arguments: '{}' } },
      { id: 'tc-2', function: { name: 'search_pickup_menu', arguments: JSON.stringify({ query: 'sushi' }) } },
      { id: 'tc-3', function: { name: 'get_reservation_context', arguments: '{}' } }
    ]
  }
};
(async () => {
  console.log('POST', url);
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
    body: JSON.stringify(payload)
  });
  console.log('Status:', response.status);
  const text = await response.text();
  try { console.log(JSON.stringify(JSON.parse(text), null, 2)); }
  catch { console.log(text); }
  if (response.status !== 200) process.exitCode = 1;
})();
