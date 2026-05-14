import React, { useState, useEffect } from 'react';
import { controlSystem } from '../services/api';

const Dashboard = () => {
  const [status, setStatus] = useState({ state: 'idle', last_action: null });
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(false);

  const fetchStatus = async () => {
    try {
      const response = await controlSystem.getSystemStatus();
      setStatus(response.data);
    } catch (error) {
      console.error('Error fetching status:', error);
    }
  };

  const fetchLogs = async () => {
    try {
      const response = await controlSystem.getLogs();
      setLogs(response.data);
    } catch (error) {
      console.error('Error fetching logs:', error);
    }
  };

  useEffect(() => {
    fetchStatus();
    fetchLogs();
    const interval = setInterval(() => {
      fetchStatus();
      fetchLogs();
    }, 5000);
    return () => clearInterval(interval);
  }, []);

  const handleStart = async () => {
    setLoading(true);
    try {
      await controlSystem.startRecording();
      fetchStatus();
    } catch (error) {
      alert('Failed to start recording');
    }
    setLoading(false);
  };

  const handleStop = async () => {
    setLoading(true);
    try {
      await controlSystem.stopRecording();
      fetchStatus();
    } catch (error) {
      alert('Failed to stop recording');
    }
    setLoading(false);
  };

  return (
    <div style={{ padding: '20px', fontFamily: 'Arial' }}>
      <h1>Recording Control Dashboard</h1>
      <div style={{ marginBottom: '20px', padding: '15px', border: '1px solid #ccc', borderRadius: '5px' }}>
        <h3>System Status</h3>
        <p>State: <strong>{status.state.toUpperCase()}</strong></p>
        <p>Last Action: {status.last_action || 'None'}</p>
        <button 
          onClick={handleStart} 
          disabled={status.state === 'recording' || loading}
          style={{ marginRight: '10px', padding: '10px 20px', backgroundColor: '#4CAF50', color: 'white', border: 'none', borderRadius: '3px', cursor: 'pointer' }}
        >
          Start Recording
        </button>
        <button 
          onClick={handleStop} 
          disabled={status.state !== 'recording' || loading}
          style={{ padding: '10px 20px', backgroundColor: '#f44336', color: 'white', border: 'none', borderRadius: '3px', cursor: 'pointer' }}
        >
          Stop Recording
        </button>
      </div>
      <div>
        <h3>Activity Logs</h3>
        <div style={{ maxHeight: '300px', overflowY: 'auto', border: '1px solid #eee', padding: '10px' }}>
          {logs.map((log, index) => (
            <div key={index} style={{ marginBottom: '5px', fontSize: '0.9em' }}>
              <span style={{ color: '#666' }}>[{new Date(log.timestamp).toLocaleString()}]</span> {log.message}
            </div>
          )).reverse()}
        </div>
      </div>
    </div>
  );
};

export default Dashboard;
