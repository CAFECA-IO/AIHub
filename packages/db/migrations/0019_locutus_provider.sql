-- Info: (20261219 - Luphia) 第八個供應商：Locutus 節點（自有的地端模型）。沒有上游網址與金鑰，請求經閘道的集線器派給節點（kind = locutus）；
-- Info: (20261219 - Luphia) 它的模型只有內部服務金鑰可以呼叫，不列在 /v1/models。預設停用，模型由後臺從節點的宣告同步。
INSERT INTO "providers" ("id","name","kind","base_url","max_tokens_param","enabled","sort") VALUES
	('locutus','Locutus 節點','locutus','hub:','max_tokens',false,70);
