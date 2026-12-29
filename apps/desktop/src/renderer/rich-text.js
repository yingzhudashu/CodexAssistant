// 使用成熟解析器处理围栏、列表和表格；禁止原始 HTML，正文不能变成可执行节点。
const markdown = window.markdownit({
  html: false,
  // 裸 URL 也要成为可操作的链接；点击事件由工作台转交主进程，
  // 不让受限 renderer 直接导航或把外部页面嵌入窗口。
  linkify: true,
  typographer: false,
});
markdown.renderer.rules.link_open = (tokens, index, options, _env, self) => {
  tokens[index].attrSet("data-external-link", "true");
  tokens[index].attrSet("rel", "noreferrer noopener");
  return self.renderToken(tokens, index, options);
};
markdown.renderer.rules.text = (tokens, index) =>
  markdown.utils
    .escapeHtml(tokens[index].content)
    .replace(/\$([^$\n]+)\$/g, '<span class="rich-math">$1</span>');
window.renderRichText = (text) =>
  markdown.render(String(text || "")) ||
  '<p class="muted">暂未提供可读内容。</p>';
