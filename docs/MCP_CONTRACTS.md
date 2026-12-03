# MCP Contracts — ModelBridge Local Server

Tài liệu này mô tả contract của các MCP tool mà ModelBridge cung cấp. Phần **schema** ở cuối tài liệu được sinh tự động từ định nghĩa Zod trong [`packages/core/src/tools/schemas.ts`](../packages/core/src/tools/schemas.ts). Test `packages/core/test/contracts-doc.test.ts` sẽ fail nếu tài liệu lệch khỏi code.

## Endpoint và transport

- HTTP: `POST http://127.0.0.1:17890/mcp` (cấu hình được port), dùng Streamable HTTP theo MCP **2026-07-28**, stateless theo từng request.
- Client đời 2025 (`initialize` với protocol `2025-xx`) cũng được phục vụ, nhưng **không có `Mcp-Session-Id`**. `GET` và `DELETE` trả `405`.
- stdio: lệnh `modelbridge bridge` (đọc token từ biến môi trường `MODELBRIDGE_TOKEN`).
- Mọi request bắt buộc có `Authorization: Bearer <Local Access Token>`. Thiếu hoặc sai token thì nhận HTTP `401`.

## Quyền và discovery

- `tools/list` chỉ trả các tool vừa đang bật ở cấp server vừa được cấp cho client của token đó.
- Gọi một tool không được phép trả tool error với mã `PERMISSION_DENIED`.
- Client mới mặc định chỉ có các tool miễn phí: `list_available_models`, `get_model_capabilities`, `get_artifact`, `list_workspaces`.
- Các tool tốn API credit hoặc hạn mức subscription (`generate_text`, `generate_image`, `review_code`, `ask_claude`, `ask_codex`, `delegate_task`) phải được người dùng cấp quyền tường minh.

## Kết quả thành công

- `structuredContent` theo output schema bên dưới, luôn có `request_id`, `provider`, `model`, `duration_ms` (`provider`/`model` là `null` với tool không gọi provider).
- `content[0]` là text chứa JSON của `structuredContent`, dành cho client không đọc structured content.
- `generate_image` và `get_artifact` có thêm block `image` (base64) nếu file không vượt giới hạn inline (mặc định 4 MB). Nếu vượt, chỉ có `file_path` và `artifact_id`.
- `usage` là `null` khi provider không trả số liệu usage. ModelBridge không ước lượng token.

## Lỗi

Lỗi khi thực thi tool được trả dưới dạng `CallToolResult` với `isError: true`. `content[0].text` là JSON:

```json
{ "code": "RATE_LIMITED", "message": "The openai API rate limit was reached. Retry later.", "retryable": true, "request_id": "req_..." }
```

Lỗi không bao giờ chứa stack trace, API key hay Local Access Token.

| Mã | Ý nghĩa |
|---|---|
| `AUTH_REQUIRED` | Thiếu hoặc sai token (HTTP 401, ở tầng transport) |
| `PERMISSION_DENIED` | Client không được cấp tool này, hoặc tool đang bị tắt |
| `INVALID_INPUT` | Input sai schema hoặc vượt giới hạn, tham số model không hỗ trợ, artifact không tồn tại |
| `MODEL_UNAVAILABLE` | Model chưa đăng ký, đang tắt, chưa có default, hoặc provider đang tắt |
| `CAPABILITY_UNSUPPORTED` | Model hoặc provider không có capability cần thiết |
| `PROVIDER_AUTH_FAILED` | Chưa cấu hình API key, provider từ chối key, hoặc CLI (`claude-cli`/`codex-cli`) chưa đăng nhập |
| `RATE_LIMITED` | Hàng đợi đầy, client vượt rate limit, hoặc provider trả 429 |
| `QUOTA_EXCEEDED` | Tài khoản provider hết quota hoặc credit, hoặc gói subscription chạm giới hạn sử dụng |
| `TIMEOUT` | Quá thời gian chờ đã cấu hình |
| `CANCELLED` | Client hủy request (ngắt HTTP hoặc gửi `notifications/cancelled`) hoặc server tắt |
| `ARTIFACT_IO_ERROR` | Thư mục output chưa cấu hình hoặc không ghi được, hoặc file artifact đã mất |
| `INTERNAL_ERROR` | Lỗi nội bộ, hoặc provider trả 5xx / lỗi kết nối (`retryable: true`) |

## Ghi chú hành vi

- **Không tự fallback**: model hoặc provider lỗi thì trả lỗi, không chuyển sang model khác.
- **Retry**: server chỉ tự retry lỗi xảy ra *trước khi* request tới được provider (ví dụ `ECONNREFUSED`). Lỗi 5xx và timeout không được tự retry để tránh bị tính phí hai lần.
- **`review_code`** chỉ gửi đúng chuỗi `code` mà client truyền vào. Nếu model trả về nội dung không parse được thì `parse_status` là `"unstructured"` và văn bản gốc nằm ở `review_text`.
- **`get_artifact`**: artifact của client khác được báo lỗi giống hệt artifact không tồn tại.
- **`ask_claude` / `ask_codex`** chạy Claude Code CLI / Codex CLI đã đăng nhập trên máy (provider `claude-cli` / `codex-cli`). Agent con không có tool nào và không có MCP server nào. Tốn hạn mức subscription của người dùng.
- **`delegate_task`** chỉ nhận `workspace_id` của workspace người dùng đã đăng ký trong app hoặc bằng `modelbridge workspace add`, không nhận đường dẫn. Mặc định `mode: "read"` (không sửa được file). `mode: "write"` chỉ chạy khi người dùng đã bật quyền ghi cho workspace; agent con không có Bash/shell. `changed_files` là đường dẫn tương đối trong workspace, `null` khi không xác định được.
- **`list_workspaces`** không bao giờ trả đường dẫn thư mục.

## Schema (sinh tự động)

<!-- BEGIN GENERATED: do not edit by hand; run `UPDATE_CONTRACTS=1 pnpm test contracts-doc` -->

### `list_available_models`

List the enabled models ModelBridge can call (OpenAI, Anthropic), with capabilities and defaults. Free; does not call any provider.

Annotations: `readOnlyHint=true`, `destructiveHint=false`, `idempotentHint=true`, `openWorldHint=false`

Input schema:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "capability": {
      "description": "Only return models with this capability.",
      "type": "string",
      "enum": [
        "text",
        "image-generation",
        "vision",
        "code-review"
      ]
    }
  },
  "additionalProperties": false
}
```

Output schema (`structuredContent`):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "request_id": {
      "type": "string"
    },
    "provider": {
      "type": [
        "string",
        "null"
      ]
    },
    "model": {
      "type": [
        "string",
        "null"
      ]
    },
    "duration_ms": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "models": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "provider": {
            "type": "string"
          },
          "model": {
            "type": "string"
          },
          "display_name": {
            "type": [
              "string",
              "null"
            ]
          },
          "capabilities": {
            "type": "array",
            "items": {
              "type": "string",
              "enum": [
                "text",
                "image-generation",
                "vision",
                "code-review"
              ]
            }
          },
          "default_for": {
            "type": "array",
            "items": {
              "type": "string",
              "enum": [
                "text",
                "image-generation",
                "vision",
                "code-review"
              ]
            }
          },
          "credential_configured": {
            "type": "boolean"
          }
        },
        "required": [
          "provider",
          "model",
          "display_name",
          "capabilities",
          "default_for",
          "credential_configured"
        ],
        "additionalProperties": false
      }
    }
  },
  "required": [
    "request_id",
    "provider",
    "model",
    "duration_ms",
    "models"
  ],
  "additionalProperties": false
}
```

### `get_model_capabilities`

Show capabilities and supported image parameters (size, quality, output_format) of one model. Free; reads local registry only.

Annotations: `readOnlyHint=true`, `destructiveHint=false`, `idempotentHint=true`, `openWorldHint=false`

Input schema:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "model": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Model id as listed by list_available_models. Omit to use the configured default."
    },
    "provider": {
      "type": "string",
      "enum": [
        "openai",
        "anthropic",
        "claude-cli",
        "codex-cli"
      ],
      "description": "Provider id. Omit to use the default model for the capability."
    }
  },
  "required": [
    "model"
  ],
  "additionalProperties": false
}
```

Output schema (`structuredContent`):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "request_id": {
      "type": "string"
    },
    "provider": {
      "type": [
        "string",
        "null"
      ]
    },
    "model": {
      "type": [
        "string",
        "null"
      ]
    },
    "duration_ms": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "enabled": {
      "type": "boolean"
    },
    "capabilities": {
      "type": "array",
      "items": {
        "type": "string",
        "enum": [
          "text",
          "image-generation",
          "vision",
          "code-review"
        ]
      }
    },
    "default_for": {
      "type": "array",
      "items": {
        "type": "string",
        "enum": [
          "text",
          "image-generation",
          "vision",
          "code-review"
        ]
      }
    },
    "image_parameters": {
      "anyOf": [
        {
          "type": "object",
          "properties": {
            "size": {
              "anyOf": [
                {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                },
                {
                  "type": "string",
                  "const": "unknown"
                }
              ]
            },
            "quality": {
              "anyOf": [
                {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                },
                {
                  "type": "string",
                  "const": "unknown"
                }
              ]
            },
            "output_format": {
              "anyOf": [
                {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                },
                {
                  "type": "string",
                  "const": "unknown"
                }
              ]
            }
          },
          "required": [
            "size",
            "quality",
            "output_format"
          ],
          "additionalProperties": false
        },
        {
          "type": "null"
        }
      ]
    }
  },
  "required": [
    "request_id",
    "provider",
    "model",
    "duration_ms",
    "enabled",
    "capabilities",
    "default_for",
    "image_parameters"
  ],
  "additionalProperties": false
}
```

### `generate_text`

Generate text with another provider's model (e.g. ask Claude via Anthropic, or an OpenAI model). Billed to the user's API key.

Annotations: `readOnlyHint=false`, `destructiveHint=false`, `idempotentHint=false`, `openWorldHint=true`

Input schema:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "prompt": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200000,
      "description": "The user prompt sent to the model."
    },
    "system": {
      "description": "Optional system instructions.",
      "type": "string",
      "maxLength": 50000
    },
    "provider": {
      "type": "string",
      "enum": [
        "openai",
        "anthropic",
        "claude-cli",
        "codex-cli"
      ],
      "description": "Provider id. Omit to use the default model for the capability."
    },
    "model": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Model id as listed by list_available_models. Omit to use the configured default."
    },
    "max_output_tokens": {
      "type": "integer",
      "minimum": 1,
      "maximum": 200000
    },
    "temperature": {
      "type": "number",
      "minimum": 0,
      "maximum": 2
    }
  },
  "required": [
    "prompt"
  ],
  "additionalProperties": false
}
```

Output schema (`structuredContent`):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "request_id": {
      "type": "string"
    },
    "provider": {
      "type": [
        "string",
        "null"
      ]
    },
    "model": {
      "type": [
        "string",
        "null"
      ]
    },
    "duration_ms": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "text": {
      "type": "string"
    },
    "finish_reason": {
      "type": [
        "string",
        "null"
      ]
    },
    "usage": {
      "anyOf": [
        {
          "type": "object",
          "properties": {
            "input_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "output_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "cached_input_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "image_count": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": [
            "input_tokens",
            "output_tokens",
            "cached_input_tokens",
            "image_count"
          ],
          "additionalProperties": false
        },
        {
          "type": "null"
        }
      ]
    }
  },
  "required": [
    "request_id",
    "provider",
    "model",
    "duration_ms",
    "text",
    "finish_reason",
    "usage"
  ],
  "additionalProperties": false
}
```

### `generate_image`

Generate an image with an OpenAI image model and save it to the user's authorized output folder. Returns an artifact id and file path. Billed to the user's API key.

Annotations: `readOnlyHint=false`, `destructiveHint=false`, `idempotentHint=false`, `openWorldHint=true`

Input schema:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "prompt": {
      "type": "string",
      "minLength": 1,
      "maxLength": 32000,
      "description": "Description of the image to generate."
    },
    "provider": {
      "type": "string",
      "enum": [
        "openai",
        "anthropic",
        "claude-cli",
        "codex-cli"
      ],
      "description": "Provider id. Omit to use the default model for the capability."
    },
    "model": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Model id as listed by list_available_models. Omit to use the configured default."
    },
    "size": {
      "description": "e.g. 1024x1024. Check get_model_capabilities for supported values.",
      "type": "string",
      "pattern": "^(auto|\\d{2,5}x\\d{2,5})$"
    },
    "quality": {
      "description": "e.g. low, medium, high. Check get_model_capabilities for supported values.",
      "type": "string",
      "pattern": "^[a-z]{1,16}$"
    },
    "output_format": {
      "type": "string",
      "enum": [
        "png",
        "jpeg",
        "webp"
      ]
    }
  },
  "required": [
    "prompt"
  ],
  "additionalProperties": false
}
```

Output schema (`structuredContent`):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "request_id": {
      "type": "string"
    },
    "provider": {
      "type": [
        "string",
        "null"
      ]
    },
    "model": {
      "type": [
        "string",
        "null"
      ]
    },
    "duration_ms": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "artifact_id": {
      "type": "string"
    },
    "mime_type": {
      "type": "string"
    },
    "file_path": {
      "type": "string"
    },
    "size_bytes": {
      "type": "integer",
      "minimum": -9007199254740991,
      "maximum": 9007199254740991
    },
    "inline": {
      "type": "boolean"
    },
    "usage": {
      "anyOf": [
        {
          "type": "object",
          "properties": {
            "input_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "output_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "cached_input_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "image_count": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": [
            "input_tokens",
            "output_tokens",
            "cached_input_tokens",
            "image_count"
          ],
          "additionalProperties": false
        },
        {
          "type": "null"
        }
      ]
    }
  },
  "required": [
    "request_id",
    "provider",
    "model",
    "duration_ms",
    "artifact_id",
    "mime_type",
    "file_path",
    "size_bytes",
    "inline",
    "usage"
  ],
  "additionalProperties": false
}
```

### `review_code`

Ask another provider's model to review the code you pass in `code` (only that text is sent). Returns a summary and structured findings. Billed to the user's API key.

Annotations: `readOnlyHint=false`, `destructiveHint=false`, `idempotentHint=false`, `openWorldHint=true`

Input schema:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "code": {
      "type": "string",
      "minLength": 1,
      "maxLength": 500000,
      "description": "The source code to review (content, not a file path). Only this text is sent to the provider."
    },
    "language": {
      "type": "string",
      "maxLength": 50
    },
    "focus": {
      "maxItems": 4,
      "type": "array",
      "items": {
        "type": "string",
        "enum": [
          "correctness",
          "security",
          "performance",
          "readability"
        ]
      }
    },
    "instructions": {
      "type": "string",
      "maxLength": 10000
    },
    "provider": {
      "type": "string",
      "enum": [
        "openai",
        "anthropic",
        "claude-cli",
        "codex-cli"
      ],
      "description": "Provider id. Omit to use the default model for the capability."
    },
    "model": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Model id as listed by list_available_models. Omit to use the configured default."
    }
  },
  "required": [
    "code"
  ],
  "additionalProperties": false
}
```

Output schema (`structuredContent`):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "request_id": {
      "type": "string"
    },
    "provider": {
      "type": [
        "string",
        "null"
      ]
    },
    "model": {
      "type": [
        "string",
        "null"
      ]
    },
    "duration_ms": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "parse_status": {
      "type": "string",
      "enum": [
        "structured",
        "unstructured"
      ]
    },
    "summary": {
      "type": [
        "string",
        "null"
      ]
    },
    "findings": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "severity": {
            "type": "string",
            "enum": [
              "critical",
              "high",
              "medium",
              "low",
              "info"
            ]
          },
          "title": {
            "type": "string"
          },
          "detail": {
            "type": "string"
          },
          "line": {
            "anyOf": [
              {
                "type": "integer",
                "minimum": -9007199254740991,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "severity",
          "title",
          "detail",
          "line"
        ],
        "additionalProperties": false
      }
    },
    "review_text": {
      "type": [
        "string",
        "null"
      ]
    },
    "usage": {
      "anyOf": [
        {
          "type": "object",
          "properties": {
            "input_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "output_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "cached_input_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "image_count": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": [
            "input_tokens",
            "output_tokens",
            "cached_input_tokens",
            "image_count"
          ],
          "additionalProperties": false
        },
        {
          "type": "null"
        }
      ]
    }
  },
  "required": [
    "request_id",
    "provider",
    "model",
    "duration_ms",
    "parse_status",
    "summary",
    "findings",
    "review_text",
    "usage"
  ],
  "additionalProperties": false
}
```

### `get_artifact`

Get an artifact (e.g. generated image) previously created by this client, by artifact id.

Annotations: `readOnlyHint=true`, `destructiveHint=false`, `idempotentHint=true`, `openWorldHint=false`

Input schema:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "artifact_id": {
      "type": "string",
      "pattern": "^art_[0-9A-Za-z]{10,40}$",
      "description": "Artifact id returned by generate_image."
    },
    "include_content": {
      "description": "Include inline image content (default true).",
      "type": "boolean"
    }
  },
  "required": [
    "artifact_id"
  ],
  "additionalProperties": false
}
```

Output schema (`structuredContent`):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "request_id": {
      "type": "string"
    },
    "provider": {
      "type": [
        "string",
        "null"
      ]
    },
    "model": {
      "type": [
        "string",
        "null"
      ]
    },
    "duration_ms": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "artifact_id": {
      "type": "string"
    },
    "mime_type": {
      "type": "string"
    },
    "file_path": {
      "type": "string"
    },
    "size_bytes": {
      "type": "integer",
      "minimum": -9007199254740991,
      "maximum": 9007199254740991
    },
    "created_at": {
      "type": "string"
    },
    "inline": {
      "type": "boolean"
    }
  },
  "required": [
    "request_id",
    "provider",
    "model",
    "duration_ms",
    "artifact_id",
    "mime_type",
    "file_path",
    "size_bytes",
    "created_at",
    "inline"
  ],
  "additionalProperties": false
}
```

### `ask_claude`

Ask Claude (through the user's logged-in Claude Code CLI) a question. Answer-only: the sub-agent cannot read files, run commands or use tools. Uses the user's Claude subscription quota.

Annotations: `readOnlyHint=false`, `destructiveHint=false`, `idempotentHint=false`, `openWorldHint=true`

Input schema:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "prompt": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200000,
      "description": "The question or instruction for the other agent."
    },
    "system": {
      "description": "Optional system instructions.",
      "type": "string",
      "maxLength": 50000
    },
    "model": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Model id or alias as listed by list_available_models. Omit to use the default for that agent."
    }
  },
  "required": [
    "prompt"
  ],
  "additionalProperties": false
}
```

Output schema (`structuredContent`):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "request_id": {
      "type": "string"
    },
    "provider": {
      "type": [
        "string",
        "null"
      ]
    },
    "model": {
      "type": [
        "string",
        "null"
      ]
    },
    "duration_ms": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "text": {
      "type": "string"
    },
    "usage": {
      "anyOf": [
        {
          "type": "object",
          "properties": {
            "input_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "output_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "cached_input_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "image_count": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": [
            "input_tokens",
            "output_tokens",
            "cached_input_tokens",
            "image_count"
          ],
          "additionalProperties": false
        },
        {
          "type": "null"
        }
      ]
    }
  },
  "required": [
    "request_id",
    "provider",
    "model",
    "duration_ms",
    "text",
    "usage"
  ],
  "additionalProperties": false
}
```

### `ask_codex`

Ask Codex (through the user's logged-in Codex CLI) a question. Answer-only: the sub-agent cannot read files, run commands or use tools. Uses the user's ChatGPT subscription quota.

Annotations: `readOnlyHint=false`, `destructiveHint=false`, `idempotentHint=false`, `openWorldHint=true`

Input schema:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "prompt": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200000,
      "description": "The question or instruction for the other agent."
    },
    "system": {
      "description": "Optional system instructions.",
      "type": "string",
      "maxLength": 50000
    },
    "model": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Model id or alias as listed by list_available_models. Omit to use the default for that agent."
    }
  },
  "required": [
    "prompt"
  ],
  "additionalProperties": false
}
```

Output schema (`structuredContent`):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "request_id": {
      "type": "string"
    },
    "provider": {
      "type": [
        "string",
        "null"
      ]
    },
    "model": {
      "type": [
        "string",
        "null"
      ]
    },
    "duration_ms": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "text": {
      "type": "string"
    },
    "usage": {
      "anyOf": [
        {
          "type": "object",
          "properties": {
            "input_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "output_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "cached_input_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "image_count": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": [
            "input_tokens",
            "output_tokens",
            "cached_input_tokens",
            "image_count"
          ],
          "additionalProperties": false
        },
        {
          "type": "null"
        }
      ]
    }
  },
  "required": [
    "request_id",
    "provider",
    "model",
    "duration_ms",
    "text",
    "usage"
  ],
  "additionalProperties": false
}
```

### `list_workspaces`

List the workspaces the user registered for delegate_task (id, name, whether writes are allowed). Free; no paths are returned.

Annotations: `readOnlyHint=true`, `destructiveHint=false`, `idempotentHint=true`, `openWorldHint=false`

Input schema:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {},
  "additionalProperties": false
}
```

Output schema (`structuredContent`):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "request_id": {
      "type": "string"
    },
    "provider": {
      "type": [
        "string",
        "null"
      ]
    },
    "model": {
      "type": [
        "string",
        "null"
      ]
    },
    "duration_ms": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "workspaces": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "name": {
            "type": "string"
          },
          "allow_write": {
            "type": "boolean"
          }
        },
        "required": [
          "id",
          "name",
          "allow_write"
        ],
        "additionalProperties": false
      }
    }
  },
  "required": [
    "request_id",
    "provider",
    "model",
    "duration_ms",
    "workspaces"
  ],
  "additionalProperties": false
}
```

### `delegate_task`

Give a task to the other agent (Claude Code or Codex) inside a workspace the user registered. Read-only by default; mode "write" works only if the user allowed writes for that workspace, and never runs shell commands. Uses the user's subscription quota.

Annotations: `readOnlyHint=false`, `destructiveHint=true`, `idempotentHint=false`, `openWorldHint=true`

Input schema:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "agent": {
      "type": "string",
      "enum": [
        "claude",
        "codex"
      ],
      "description": "Which agent runs the task: \"claude\" (Claude Code) or \"codex\" (Codex)."
    },
    "workspace_id": {
      "type": "string",
      "minLength": 1,
      "maxLength": 64,
      "description": "Id of a workspace the user registered in ModelBridge (see list_workspaces). Not a path."
    },
    "task": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200000,
      "description": "What the agent should do in the workspace."
    },
    "mode": {
      "description": "\"read\" (default) cannot change files. \"write\" may edit files and needs the user to allow writes for the workspace.",
      "type": "string",
      "enum": [
        "read",
        "write"
      ]
    },
    "model": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Model id or alias as listed by list_available_models. Omit to use the default for that agent."
    }
  },
  "required": [
    "agent",
    "workspace_id",
    "task"
  ],
  "additionalProperties": false
}
```

Output schema (`structuredContent`):

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "request_id": {
      "type": "string"
    },
    "provider": {
      "type": [
        "string",
        "null"
      ]
    },
    "model": {
      "type": [
        "string",
        "null"
      ]
    },
    "duration_ms": {
      "type": "integer",
      "minimum": 0,
      "maximum": 9007199254740991
    },
    "mode": {
      "type": "string",
      "enum": [
        "read",
        "write"
      ]
    },
    "summary": {
      "type": "string"
    },
    "changed_files": {
      "anyOf": [
        {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        {
          "type": "null"
        }
      ]
    },
    "usage": {
      "anyOf": [
        {
          "type": "object",
          "properties": {
            "input_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "output_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "cached_input_tokens": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            },
            "image_count": {
              "anyOf": [
                {
                  "type": "integer",
                  "minimum": -9007199254740991,
                  "maximum": 9007199254740991
                },
                {
                  "type": "null"
                }
              ]
            }
          },
          "required": [
            "input_tokens",
            "output_tokens",
            "cached_input_tokens",
            "image_count"
          ],
          "additionalProperties": false
        },
        {
          "type": "null"
        }
      ]
    }
  },
  "required": [
    "request_id",
    "provider",
    "model",
    "duration_ms",
    "mode",
    "summary",
    "changed_files",
    "usage"
  ],
  "additionalProperties": false
}
```

### Error codes

- `AUTH_REQUIRED`
- `PERMISSION_DENIED`
- `INVALID_INPUT`
- `MODEL_UNAVAILABLE`
- `CAPABILITY_UNSUPPORTED`
- `PROVIDER_AUTH_FAILED`
- `RATE_LIMITED`
- `QUOTA_EXCEEDED`
- `TIMEOUT`
- `CANCELLED`
- `ARTIFACT_IO_ERROR`
- `INTERNAL_ERROR`

<!-- END GENERATED -->
