# BrandLens 官网

BrandLens 品牌数据分析引擎的产品官网，托管于 GitHub Pages：

**https://10101010101ww.github.io/brandlens/**

## 功能

- 产品能力、分析流程、工作台与交付物介绍
- **浏览器端在线分析器**：上传 CSV / XLSX / XLS，自动识别字段类型，选择指标、分组维度与时间字段，生成 KPI、图表、自动发现与数据画像
- 导出独立 HTML 分析简报（可离线打开或打印为 PDF）
- 响应式布局，适配桌面与移动端

所有解析、计算、图表与报告导出均在浏览器本地完成，不发起任何数据上传请求。

## 技术栈

- 原生 HTML / CSS / JavaScript，无构建步骤
- [SheetJS](https://sheetjs.com/)（Apache-2.0）负责表格读取
- 图表使用原生 SVG 绘制

第三方许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 本地运行

直接打开 `index.html` 即可，或启动一个静态服务器：

```bash
python -m http.server 8080
```

## 发布

仓库的 `main` 分支根目录即为网站根目录。推送到 `main` 后，GitHub Pages 会自动更新。
