self.addEventListener('fetch', event => {
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() =>
      new Response('连接不到团队知识库，请检查网络后刷新。', {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      })))
  }
})
