# Pwd Note

本地优先的 Electron 密钥笔记本，支持：

- 桌面端密钥管理
- 随机密码生成
- 本地加密存储
- React 工作区编辑界面
- 可折叠 AI 助手
- 云端 LLM / 本地 Ollama 双路配置

## 功能概览

- 密钥目录
  - 按账号、网址、标签、说明搜索
  - 左侧列表快速切换记录
  - 适配 16:9 桌面默认布局
- 记录编辑
  - 编辑标题、标签、密钥内容、网址、说明、用户名/环境、长度信息
  - 网址协议下拉支持 `http://` / `https://`
  - 如果输入框里直接输入带协议的网址，会自动同步协议选项
- 随机密钥生成
  - 自定义最小/最大长度
  - 可选大写、小写、数字、特殊字符
  - 支持单条生成并写入
  - 支持批量生成并保存 10 条
- AI 助手
  - 默认折叠，可通过右侧浮动按钮展开
  - 助手回复支持 Markdown 渲染，云端 SSE / Ollama NDJSON 流式输出
  - 支持云端模型或本地 Ollama
  - 内置工具式查询能力，可搜索记录、读取记录详情、查看密码库概况
  - 助手返回的动作按钮可直接筛选记录或跳转到编辑页
- 数据导入导出
  - 支持 AES-256-GCM 与 ChaCha20-Poly1305 加密导出/导入
  - 支持按更新时间合并加密导入记录
  - 支持 `PWD-NOTE-BATCH/1` 文本批量上传

## 当前安全模型

当前默认模式是系统自动解锁模式，不要求每次打开应用都手动输入主密码。

- 每个密码库会生成一个随机 32 字节本地库密钥
- 库密钥通过 Electron `safeStorage` 包装后存入本地配置
- 具体密钥内容使用 `aes-256-gcm` 加密后存盘
- 密码库初始化时生成独立随机 salt；AI 工具只收到基于该 salt 的不可逆 HMAC 指纹，不会收到密钥明文
- 云端 Provider 的 API Key 在安全模式启用后也会使用本地会话密钥加密保存

这意味着：

- 正常情况下，应用启动后可以自动解锁本地数据
- 数据仍然是加密落盘，不是明文保存
- 如果本地配置里的系统包装密钥丢失或被替换，旧记录可能无法解密

## 关于旧记录无法解密

项目当前已经对“旧密钥版本记录”做了兼容显示：

- 元数据仍然可以查看
- 密钥明文如果无法解密，会显示明确警告
- 你可以手动重新录入新的密钥内容并保存，让该记录重新按当前本地库密钥加密

但有一个硬限制：

- 如果旧记录是用旧 `wrappedKey` 加密的，而旧配置文件已经丢失，那么原密文无法从当前数据中直接恢复

建议保留以下文件的备份：

- `~/.config/pwd-note/config.json`

## AI 助手能力

AI 助手不是直接扫整个界面，而是通过内置工具访问密码库：

- `vault_search_records`
  - 根据关键词、标签检索候选记录
- `vault_get_record`
  - 读取单条记录详情
  - 是否返回明文由当前 Provider 和隐私配置决定
- `vault_overview`
  - 获取记录数量、标签分布、最近更新项

支持的 Provider：

- `auto`
- `cloud`
- `ollama`

用户配置界面可设置：

- 默认 Provider
- 系统提示词
- 最大工具轮次
- 是否允许云端读取密钥明文
- 是否允许本地模型读取密钥明文
- Cloud `baseUrl` / `apiKey` / `model`
- Ollama `baseUrl` / `model` / `keepAlive`
- 加密导出算法，以及加密库导入/导出、批量文本上传

### 批量文本格式

批量上传文件必须以 `PWD-NOTE-BATCH/1` 开头，每条记录使用单独的 `---` 分隔：

```text
PWD-NOTE-BATCH/1
---
account: GitHub
content: ghp_example_token
tags: 工作,代码
url: https://github.com
username: default
description: 个人代码仓库
minlength: 32
maxlength: 40
---
account: 公司邮箱
content: another-secret
tags: 工作,邮箱
```

`content` 是唯一必填字段；每条成功导入的记录都会在本地重新加密，导入文件本身不会被保存。

## 技术栈

- Electron
- React 19
- TypeScript
- electron-store
- esbuild
- Notyf

## 本地开发

### 环境要求

- Node.js 20+
- npm

### 安装依赖

```bash
npm install
```

### 启动开发环境

```bash
npm run start
```

### 构建

```bash
npm run build
```

### 类型检查

```bash
npm run typecheck
```

### 打包

```bash
npm run package
```

### 生成安装产物

```bash
npm run make
```

## 目录说明

```text
.
├── main.ts                     # Electron 主进程与 IPC 注册
├── preload.ts                  # 渲染进程桥接 API
├── renderer/
│   ├── app.tsx                 # 主 React 工作区
│   └── app.css                 # 主工作区样式
├── services/
│   ├── vault-service.ts        # 密码库存储、加密、导入导出逻辑
│   └── assistant-service.ts    # AI 助手与内置工具执行
├── types/
│   ├── global.d.ts             # 渲染进程全局类型
│   └── models.d.ts             # 共享模型定义
├── scripts/
│   └── build-renderer.mjs      # 前端构建脚本
└── index.html                  # React 入口页面
```

## 数据模型摘要

每条记录大致包含：

- `id`
- `createTime`
- `updateTime`
- `account`
- `content`
- `description`
- `url`
- `tags`
- `userName`
- `length`
- `rules`

存储到本地时：

- 明文 `content` 不直接保留
- 使用 `secret` 字段承载加密后的密文载荷

## 使用方式

### 新建记录

1. 点击“新建密钥”
2. 填写标题、标签、密钥内容、网址、说明
3. 点击“保存记录”

### 使用随机生成器

1. 在右侧生成器中配置长度和字符规则
2. 点击“生成”写入当前记录
3. 或点击“批量”一次保存 10 条

### 使用 AI 助手

1. 点击右侧浮动按钮打开“AI 助手”
2. 直接输入自然语言，例如：
   - `帮我找出支付相关的密钥`
   - `打开 GitHub 的记录让我编辑`
   - `整理一下最近更新过的工作账号`
3. 点击助手返回的动作按钮，直接定位记录

## 已知限制

- 当前主安全路径是系统自动解锁模式
- `master password` 相关接口目前仍是兼容占位，不应视为完整可用的主密码方案
- 如果本地库密钥版本发生切换，而旧 `wrappedKey` 不可恢复，旧记录明文无法直接解密
- 当前没有完善的自动化测试集，主要依赖 `tsc`、renderer 构建和运行时验证

## 建议的后续工作

- 为不可解密记录增加列表级标识与批量修复入口
- 增加快捷键支持，例如 `Ctrl/Cmd + S`
- 为导入导出加入更明确的版本迁移提示
- 增加自动化测试，覆盖加密、导入、AI 工具调用和异常恢复路径

## License

MIT
