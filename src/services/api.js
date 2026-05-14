import axios from 'axios';

const API_URL = 'http://localhost:5000/api';

export const controlSystem = {
  getSystemStatus: () => axios.get(`${API_URL}/system/status`),
  getLogs: () => axios.get(`${API_URL}/system/logs`),
  startRecording: () => axios.post(`${API_URL}/control/start`),
  stopRecording: () => axios.post(`${API_URL}/control/stop`),
  setSchedule: (schedule) => axios.post(`${API_URL}/control/schedule`, schedule),
  updateConfig: (config) => axios.post(`${API_URL}/control/config`, config),
};
