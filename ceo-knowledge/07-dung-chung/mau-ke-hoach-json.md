---
tieu_de: Mẫu kế hoạch JSON của AI CEO
tang: shared
the: [kế hoạch, json]
phien_ban: 1
cap_nhat: 2026-12-11
nguon: worker/src/prompts.ts
da_xac_nhan: false
---

# Mẫu kế hoạch JSON

AI CEO trả về **một khối JSON duy nhất**:

```json
{
  "reply_text": "Tóm tắt ngắn gửi Giám đốc",
  "plan": {
    "code": "KH-001",
    "title": "Tên kế hoạch",
    "goal": "Mục tiêu tổng thể",
    "level": "red",
    "allocations": [
      { "department": "AI Marketing", "summary": "Tóm tắt đầu việc", "timeline": "Ngày 1-3", "color": "orange" }
    ],
    "tasks": [
      {
        "title": "Tên phiếu",
        "goal": "Mục tiêu",
        "department": "AI Marketing",
        "assignee_name": "AI Content",
        "inputs": "Đầu vào",
        "expected_output": "Đầu ra",
        "acceptance_criteria": "Tiêu chí 1; Tiêu chí 2",
        "autonomy": "green",
        "depends_on_index": [],
        "executor": "chatgpt"
      }
    ]
  }
}
```
- `depends_on_index`: chỉ số (từ 0) của các task phải xong trước.
- Giữ tiền tố `[TEST]` nếu yêu cầu có `[TEST]`.
