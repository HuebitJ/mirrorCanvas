import axios from 'axios'

const request = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || '/api',
  timeout: 30000
})

request.interceptors.request.use(config => {
  // TODO: 添加 token、traceId 等
  return config
})

request.interceptors.response.use(
  response => response.data,
  error => {
    // TODO: 统一错误处理
    return Promise.reject(error)
  }
)

export default request
