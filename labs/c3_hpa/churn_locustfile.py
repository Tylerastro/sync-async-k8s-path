"""churn_check.py 用：只匯入 user class，不帶 LoadTestShape（帶了的話 -u / -t 會被階梯蓋掉）。

Locust 會把 locustfile 所在的資料夾加進 sys.path，所以可以直接 import 同資料夾的兩個 locustfile。
"""

from locustfile import SocialUser  # noqa: F401
from probe_locustfile import ConnUser  # noqa: F401
