// 由 videokit 從 labs/*/results/ 產生（videos/ch01/data.py），不要手改。
window.VK_DATA = {
 "a3": {
  "users": 20,
  "sleep_s": 1.0,
  "fib_n": 30,
  "probe_interval_s": 0.5,
  "probe_timeout_s": 5.0,
  "runs": [
   {
    "id": "b_async_sleep",
    "label": "B · await asyncio.sleep(1)",
    "endpoint": "/experiments/async-sleep",
    "rps": 19.2,
    "p95_ms": 1000.0,
    "probe_p95_ms": 10.0,
    "probe_requests": 58,
    "probe_failures": 0,
    "app_cpu": 4.3
   },
   {
    "id": "a_sync_sleep",
    "label": "A · time.sleep(1)",
    "endpoint": "/experiments/sync-sleep",
    "rps": 0.99,
    "p95_ms": 22000.0,
    "probe_p95_ms": 5000.0,
    "probe_requests": 5,
    "probe_failures": 4,
    "app_cpu": 2.6
   },
   {
    "id": "c_cpu",
    "label": "C · fib(30)（CPU bound）",
    "endpoint": "/experiments/cpu",
    "rps": 11.83,
    "p95_ms": 1700.0,
    "probe_p95_ms": 5000.0,
    "probe_requests": 12,
    "probe_failures": 2,
    "app_cpu": 94.3
   }
  ]
 },
 "a4": {
  "users": null,
  "pool": 100,
  "threadpool": 40,
  "delay_ms": 100,
  "points": [
   {
    "x": 50,
    "sync_rps": 311.99,
    "async_rps": 264.36,
    "sync_p95_ms": 210.0,
    "async_p95_ms": 230.0,
    "sync_cpu": 54.2,
    "async_cpu": 47.2,
    "sync_cpu_steady": 58.8,
    "async_cpu_steady": 50.7,
    "sync_cpu_ms": 1.74,
    "async_cpu_ms": 1.78
   },
   {
    "x": 100,
    "sync_rps": 283.07,
    "async_rps": 387.78,
    "sync_p95_ms": 500.0,
    "async_p95_ms": 300.0,
    "sync_cpu": 54.1,
    "async_cpu": 67.5,
    "sync_cpu_steady": 58.1,
    "async_cpu_steady": 72.4,
    "sync_cpu_ms": 1.91,
    "async_cpu_ms": 1.74
   },
   {
    "x": 200,
    "sync_rps": 263.07,
    "async_rps": 483.84,
    "sync_p95_ms": 1000.0,
    "async_p95_ms": 510.0,
    "sync_cpu": 56.6,
    "async_cpu": 79.0,
    "sync_cpu_steady": 62.7,
    "async_cpu_steady": 87.1,
    "sync_cpu_ms": 2.15,
    "async_cpu_ms": 1.63
   },
   {
    "x": 400,
    "sync_rps": 231.6,
    "async_rps": 439.67,
    "sync_p95_ms": 1900.0,
    "async_p95_ms": 1100.0,
    "sync_cpu": 56.3,
    "async_cpu": 79.8,
    "sync_cpu_steady": 62.4,
    "async_cpu_steady": 84.7,
    "sync_cpu_ms": 2.43,
    "async_cpu_ms": 1.81
   }
  ]
 },
 "a6": {
  "users": 200,
  "pool": 100,
  "threadpool": null,
  "delay_ms": 100,
  "points": [
   {
    "x": 20,
    "sync_rps": 148.53,
    "async_rps": 492.86,
    "sync_p95_ms": 1800.0,
    "async_p95_ms": 510.0,
    "sync_cpu": 40.3,
    "async_cpu": 80.8,
    "sync_cpu_steady": 42.9,
    "async_cpu_steady": 87.5,
    "sync_cpu_ms": 2.72,
    "async_cpu_ms": 1.64
   },
   {
    "x": 40,
    "sync_rps": 265.31,
    "async_rps": 496.21,
    "sync_p95_ms": 1000.0,
    "async_p95_ms": 490.0,
    "sync_cpu": 55.6,
    "async_cpu": 79.9,
    "sync_cpu_steady": 60.0,
    "async_cpu_steady": 85.8,
    "sync_cpu_ms": 2.1,
    "async_cpu_ms": 1.61
   },
   {
    "x": 80,
    "sync_rps": 376.88,
    "async_rps": 487.92,
    "sync_p95_ms": 660.0,
    "async_p95_ms": 500.0,
    "sync_cpu": 76.8,
    "async_cpu": 81.6,
    "sync_cpu_steady": 82.5,
    "async_cpu_steady": 88.1,
    "sync_cpu_ms": 2.04,
    "async_cpu_ms": 1.67
   },
   {
    "x": 160,
    "sync_rps": 478.31,
    "async_rps": 479.11,
    "sync_p95_ms": 550.0,
    "async_p95_ms": 520.0,
    "sync_cpu": 92.0,
    "async_cpu": 81.4,
    "sync_cpu_steady": 102.7,
    "async_cpu_steady": 87.9,
    "sync_cpu_ms": 1.92,
    "async_cpu_ms": 1.7
   }
  ]
 }
};
