// ================================
// Event Next Door API
// ================================

const API_BASE_URL = "http://localhost:5000";

// ================================
// Token Helpers
// ================================

function setToken(token) {
    localStorage.setItem("authToken", token);
}

function getToken() {
    return localStorage.getItem("authToken");
}

function removeToken() {
    localStorage.removeItem("authToken");
}

function getAuthHeaders() {

    const token = getToken();

    const headers = {
        "Content-Type": "application/json"
    };

    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    return headers;
}

// ================================
// REGISTER
// ================================

async function register(fullName, email, phone, password, passwordConfirm) {

    try {

        const response = await fetch(`${API_BASE_URL}/api/auth/register`, {

            method: "POST",

            headers: getAuthHeaders(),

            body: JSON.stringify({

                name: fullName,

                email: email,

                password: password

            })

        });

        const data = await response.json();

        return data;

    } catch (error) {

        return {

            success: false,

            message: error.message

        };

    }

}

// ================================
// LOGIN
// ================================

async function login(email, password) {

    try {

        const response = await fetch(`${API_BASE_URL}/api/auth/login`, {

            method: "POST",

            headers: getAuthHeaders(),

            body: JSON.stringify({

                email,

                password

            })

        });

        const data = await response.json();

        if (data.success) {

            if (data.token) {
                setToken(data.token);
            }

            localStorage.setItem(
                "user",
                JSON.stringify(data.user)
            );

        }

        return data;

    } catch (error) {

        return {

            success: false,

            message: error.message

        };

    }

}

// ================================
// LOGOUT
// ================================

function logout() {

    removeToken();

    localStorage.removeItem("user");

}

// ================================
// GET PROFILE
// ================================

async function getProfile() {

    try {

        const response = await fetch(

            `${API_BASE_URL}/api/auth/profile`,

            {

                method: "GET",

                headers: getAuthHeaders()

            }

        );

        return await response.json();

    } catch (error) {

        return {

            success: false,

            message: error.message

        };

    }

}

// ================================
// AUTH CHECK
// ================================

function isAuthenticated() {

    return localStorage.getItem("user") !== null;

}

// ================================
// CURRENT USER
// ================================

function getCurrentUser() {

    const user = localStorage.getItem("user");

    return user ? JSON.parse(user) : null;

}

// ================================
// EXPORT
// ================================

const AuthAPI = {

    register,

    login,

    logout,

    getProfile,

    isAuthenticated,

    getCurrentUser

};