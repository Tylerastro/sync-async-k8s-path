// 由 videokit 從 labs/*/results/ 產生（videos/ch00/data.py），不要手改。
window.VK_DATA = {
 "a1": {
  "wait_min_s": 1.0,
  "wait_max_s": 3.0,
  "delay_ms": 100,
  "pool": 20,
  "runs": [
   {
    "users": 10,
    "rps": 4.87,
    "avg_ms": 95.8,
    "theory_rps": 4.77
   },
   {
    "users": 50,
    "rps": 24.61,
    "avg_ms": 97.5,
    "theory_rps": 23.84
   },
   {
    "users": 100,
    "rps": 48.15,
    "avg_ms": 96.9,
    "theory_rps": 47.69
   }
  ]
 },
 "little": {
  "lab": "A4",
  "mode": "async",
  "users": 200,
  "rps": 483.84,
  "predicted_ms": 413.4,
  "measured_avg_ms": 400.8,
  "delay_ms": 100,
  "pool": 100,
  "more_users": 400,
  "more_rps": 439.67,
  "more_avg_ms": 882.4
 },
 "a2": {
  "users": 300,
  "locust_cores": 4,
  "runs": [
   {
    "id": "httpuser",
    "label": "HttpUser",
    "processes": 1,
    "rps": 4828.5,
    "locust_cpu": 99.9,
    "app_cpu": 22.5,
    "app_cpu_steady": 24.3
   },
   {
    "id": "fasthttpuser",
    "label": "FastHttpUser",
    "processes": 1,
    "rps": 20349.4,
    "locust_cpu": 99.3,
    "app_cpu": 75.5,
    "app_cpu_steady": 80.8
   },
   {
    "id": "fasthttpuser_p4",
    "label": "FastHttpUser × 4 processes",
    "processes": 4,
    "rps": 25690.0,
    "locust_cpu": 122.8,
    "app_cpu": 85.1,
    "app_cpu_steady": 95.9
   }
  ]
 }
};
