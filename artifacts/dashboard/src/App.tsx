function App() {
  return (
    <div style={{
      minHeight: "100vh",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      background: "#0f1117",
      fontFamily: "system-ui, sans-serif",
      color: "#e2e8f0",
    }}>
      <div style={{ textAlign: "center", maxWidth: 480, padding: "2rem" }}>
        <div style={{ fontSize: 64, marginBottom: 16 }}>🤖</div>
        <h1 style={{ fontSize: 28, fontWeight: 700, color: "#fff", marginBottom: 8 }}>
          SmartFinance Bot
        </h1>
        <p style={{ fontSize: 16, color: "#94a3b8", marginBottom: 24 }}>
          Smart Traders PH — IQbroker Automation
        </p>
        <div style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          background: "#1e2433",
          border: "1px solid #2d3748",
          borderRadius: 999,
          padding: "8px 20px",
          fontSize: 14,
          color: "#68d391",
        }}>
          <span style={{
            width: 8, height: 8,
            borderRadius: "50%",
            background: "#68d391",
            display: "inline-block",
            boxShadow: "0 0 6px #68d391",
          }} />
          Bot is online
        </div>
      </div>
    </div>
  );
}

export default App;
