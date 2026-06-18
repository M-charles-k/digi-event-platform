// API Configuration
const API_BASE_URL = 'https://event-time-1.onrender.com';

// ===== Token Helpers =====
const setToken = (token) => {
  localStorage.setItem('authToken', token);
};

const getToken = () => {
  return localStorage.getItem('authToken');
};

const removeToken = () => {
  localStorage.removeItem('authToken');
};

const getAuthHeaders = () => {
  const token = getToken();
  return {
    'Content-Type': 'application/json',
    ...(token && { Authorization: `Bearer ${token}` }),
  };
};

// ===== AUTH API CALLS =====
async function registerUser(fullName, email, phone, password, passwordConfirm) {
  try {
    const response = await fetch(`${API_BASE_URL}/auth/register`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ fullName, email, phone, password, passwordConfirm }),
    });
    const data = await response.json();
    if (data.success) {
      setToken(data.token);
      localStorage.setItem('user', JSON.stringify(data.user));
    }
    return data;
  } catch (error) {
    return { success: false, message: error.message };
  }
}

async function loginUser(email, password) {
  try {
    const response = await fetch(`${API_BASE_URL}/auth/login`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ email, password }),
    });
    const data = await response.json();
    if (data.success) {
      setToken(data.token);
      localStorage.setItem('user', JSON.stringify(data.user));
    }
    return data;
  } catch (error) {
    return { success: false, message: error.message };
  }
}

function logoutUser() {
  removeToken();
  localStorage.removeItem('user');
  return { success: true, message: 'Logged out successfully' };
}

async function getProfile() {
  try {
    const response = await fetch(`${API_BASE_URL}/auth/profile`, {
      method: 'GET',
      headers: getAuthHeaders(),
    });
    return await response.json();
  } catch (error) {
    return { success: false, message: error.message };
  }
}

// ===== AUTH CHECK =====
function isAuthenticated() {
  return !!getToken();
}

function getCurrentUser() {
  const user = localStorage.getItem('user');
  return user ? JSON.parse(user) : null;
}

// ===== Wrap in AuthAPI Object =====
const AuthAPI = {
  registerUser,
  loginUser,
  logoutUser,
  getProfile,
  isAuthenticated,
  getCurrentUser
};
