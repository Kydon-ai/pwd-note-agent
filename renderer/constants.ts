/** 批量生成时默认创建的记录数量。 */
export const DEFAULT_BATCH_GENERATE_COUNT = 10;

/** 密码库编辑器提供的内置图标。 */
export const BUILT_IN_VAULT_ICONS = ['🔐', '🗝️', '💼', '🏠', '🛡️', '☁️', '💳', '🧪'];

/** 助手没有历史会话时展示的欢迎语。 */
export const ASSISTANT_GREETING = '可以直接问我密码库里的记录，我会先理解目录和标签，再给出可执行的建议。';

/** 批量导入弹窗展示和复制使用的文本模板。 */
export const BATCH_IMPORT_TEMPLATE = `PWD-NOTE-BATCH/1
---
account: GitLab
content: your-password
description: 生产环境 GitLab
url: https://gitlab.example.com
tags: 工作, GitLab
username: admin
---
account: Gmail
content: another-secret
tags: 邮箱`;
