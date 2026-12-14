export function seed(store, plugins) {
  for (const name of ['林知远', '陈思雨', '周明', '许安然']) {
    store.run('INSERT INTO users(name,role) VALUES(?,?)', name, name === '林知远' ? 'admin' : 'editor')
  }
  const samples = [
    ['meeting', '产品周会 · 本周进展与计划', '回顾上周产品迭代进度，确认知识库搜索体验的优化方向，梳理本周开发任务与排期。', ['产品', '周会'], 1],
    ['course', '设计系统入门与组件规范', '从色彩、字体与间距出发，学习如何搭建可复用的组件库，保持多端体验一致。', ['设计', '团队培训'], 2],
    ['meeting', '知识库 v1.0 需求评审', '讨论首版功能范围，明确成员权限、内容共享和插件扩展的优先级及验收标准。', ['需求评审', '产品'], 3],
    ['course', '高效团队协作与沟通', '结合跨部门协作案例，练习如何清晰表达需求、记录决策并跟进执行结果。', ['协作', '团队培训'], 4],
    ['meeting', '用户访谈复盘与洞察', '整理五位种子用户的访谈反馈，聚焦信息查找、知识沉淀与新人上手体验。', ['用户研究', '复盘'], 2],
    ['course', '前端工程化实践分享', '介绍项目结构、代码检查和自动化测试，演示从本地开发到持续交付的完整流程。', ['技术', '前端'], 1]
  ]
  for (const [index, [plugin, title, notes, tags, owner]] of samples.entries()) {
    if (!plugins.has(plugin)) continue
    const date = new Date(Date.now() - index * 86400000).toISOString().slice(0, 10)
    const fields = plugin === 'course'
      ? { speaker: store.get('SELECT name FROM users WHERE id=?', owner).name, notes, practice: '整理学习笔记，分享一个项目中的应用实例。' }
      : { attendees: '林知远、周明、陈思雨', notes, actions: '负责人整理结论，下次周会同步进展。' }
    const id = store.change({ id: owner }, plugins.get(plugin), { plugin, date, title, tags, fields, access: 'edit' })
    store.run('UPDATE records SET updated=updated-? WHERE id=?', index * 86400000, id)
    if (index === 0 || index === 4) store.run('INSERT INTO favorites VALUES(1,?)', id)
  }
}
