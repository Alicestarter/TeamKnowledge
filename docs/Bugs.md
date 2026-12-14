<!-- 使用示例：
## BUG-001 已修复（6a1873d）
- 位置：backend/app/main.py:141
- 描述：SPA fallback 路径穿越漏洞，`frontend_dist / full_path` 未校验，可通过 `//etc/passwd` 或编码穿越读取服务器任意文件
-->
