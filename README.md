# Pwd Note

> 一个本地优先的 Electron 密钥管理工具，支持密码记录、随机密钥生成、加密导入导出和 AI 助手。

## 界面预览

![Pwd Note 界面截图](assets/png/Pwd-Note界面截图.png)

截图中的数据已脱敏处理。

## 功能特性

- **密钥目录**：按账号、网址、标签和说明搜索记录。
- **记录编辑**：支持账户名、密钥内容、网址、标签和备注管理。
- **密钥保护**：密钥输入框支持查看、隐藏和复制。
- **随机生成器**：自定义长度以及大小写字母、数字和特殊符号规则。
- **批量生成**：批量生成前需要确认，避免误操作写入密钥库。
- **批量导入**：支持 `PWD-NOTE-BATCH/1` 文本格式，并提供模板复制功能。
- **加密导入导出**：支持 AES-256-GCM；ChaCha20-Poly1305 会根据当前 Electron 运行环境自动检测可用性。
- **定时自动备份**：可在设置中选择存储目录和备份间隔，自动保存本地加密存储快照。
- **AI 助手**：支持云端模型和本地 Ollama，可搜索记录、查看详情和定位相关记录。
- **会话历史**：保存 AI 会话及工具调用结果，支持恢复历史会话。
- **本地数据优先**：密码记录和配置默认保存在当前用户设备，不会随安装包发布。

## 安全模型

- 密钥记录使用本地密钥进行加密存储，默认使用 AES-256-GCM。
- 本地密钥通过 Electron `safeStorage` 保护。
- 云端 Provider 的 API Key 在安全模式下使用本地会话密钥加密保存。
- 手动导出使用用户单独设置的备份密码进行加密。
- 自动备份保存的是本地加密存储快照，不保存明文密钥。
- AI 助手是否可以读取密钥明文由设置中的权限开关控制。

> 当前应用默认使用系统自动解锁模式。若系统安全存储失效，旧记录可能无法解密，请务必保留可靠的加密备份。

## 数据位置

应用使用 `electron-store` 保存本地数据，数据位于 Electron 的 `userData` 目录，不会被打包进 `app.asar`。

Windows 默认位置通常为：

```text
%APPDATA%/pwd-note/
```

自动备份目录由用户在设置中自行选择。

## 批量导入格式

文件必须以 `PWD-NOTE-BATCH/1` 开头，每条记录使用单独的 `---` 分隔：

```text
PWD-NOTE-BATCH/1
---
account: GitHub
content: ghp_example_token
tags: 工作, 代码
url: https://github.com
username: default
description: 代码仓库访问令牌
---
account: 公司邮箱
content: another-secret
tags: 工作, 邮箱
```

其中 `content` 是必填字段。导入后记录会在本地重新加密保存。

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

### 类型检查

```bash
npm run typecheck
```

### 构建渲染进程

```bash
npm run build
```

## 打包发布

```bash
npm run make
```

打包产物会自动带上 `package.json` 中的版本号，例如：

```text
PwdNoteSetup-1.5.6.exe
pwd_note-1.5.6-full.nupkg
Pwd Note-win32-x64-1.5.6.zip
```

## 项目结构

```text
.
├── main.ts                         # Electron 主进程与 IPC
├── preload.ts                      # 渲染进程安全桥接 API
├── renderer/
│   ├── app.tsx                     # React 主界面
│   └── app.css                     # 主界面样式
├── services/
│   ├── vault-service.ts             # 密钥库、加密、导入导出
│   └── assistant-service.ts         # AI 助手和内置工具
├── types/                           # TypeScript 类型定义
├── scripts/                         # 构建脚本
├── assets/                          # 图标和界面资源
├── forge.config.js                  # Electron Forge 打包配置
└── package.json
```

## 已知限制

- ChaCha20-Poly1305 是否可用取决于当前 Electron 内置 OpenSSL；不支持时界面会自动禁用该选项。
- master password 相关接口目前主要用于兼容旧版本，默认应用流程使用系统安全存储。
- 当前项目自动化测试较少，主要通过 TypeScript 检查、构建流程和运行时验证保证质量。

## License

MIT
